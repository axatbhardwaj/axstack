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

// ---- A1: mutual --shared-paths, release --narrow and v0.97.0 compatibility ---------------------
function a1(scope = ['--paths', 'src/a', 'src/b', '--shared-paths', 'README']) {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, ...scope));
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  const rel = (...args) => x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  const narrow = (...args) => rel('--narrow', ...args);
  const bytes = () => readFileSync(`${x.S}/claims/c1.json`, 'utf8');
  return { x, exp, rel, narrow, bytes };
}

test('A1 help discloses --shared-paths, --narrow and the pure scope-conflict module', () => {
  const r = run('--help');
  for (const word of ['--shared-paths', '--narrow', 'scope-conflict.js', 'author-repo-wide', '040000', '120000', '160000']) {
    expect(r.out, word).toContain(word);
  }
});

test('A1 mutual --shared-paths: exact shared files coexist; one-sided or nested shared paths conflict in both orders', () => {
  const x = repo();
  ok(x.anchor());
  const acq = (claim, ...args) => x.acquire(claim, '--owner-thread-id', `d-${claim}`, '--checkout-path', x.slot(claim), ...args);
  ok(acq('s1', '--paths', 'src/a', '--shared-paths', 'README'));
  expect(x.claim('s1').scopeRef.sharedPaths).toEqual(['README']);
  ok(acq('s1', '--paths', 'src/a', '--shared-paths', 'README'));
  ok(acq('s2', '--paths', 'src/b', '--shared-paths', 'README'));
  hold(acq('s3', '--paths', 'README'), 'shared-path conflict');
  // New shared side against an existing exclusive directory.
  ok(acq('s4', '--paths', 'docs'));
  hold(acq('s5', '--issues', '5', '--shared-paths', 'docs/d'), 'shared-path conflict');
  // Selectors and flag combinations.
  hold(acq('s6', '--shared-paths', 'src/b/y'), 'selector');
  hold(acq('s7', '--repo-wide', '--shared-paths', 'README'), '--shared-paths');
  hold(acq('s8', '--paths', 'src/c', '--shared-paths', 'src/c/z'), 'overlaps');
  // Post-PR expand of shared files is bounded by the same conflict check; exclusive paths stay pre-PR only.
  const exp = (...args) => x.sc('expand', '--claim-id', 's1', '--generation', '1', '--owner-thread-id', 'd-s1', ...args);
  hold(exp('--repo-wide'), '--shared-paths');
  ok(exp('--prs', '9:feat/s1'));
  hold(exp('--paths', 'src/z'), 'before a PR');
  hold(exp('--shared-paths', 'src/b/y'), 'shared-path conflict');
  ok(exp('--shared-paths', '.agents/skills/verify-axstack/SKILL.md'));
  expect(x.claim('s1').scopeRef.sharedPaths).toEqual(['.agents/skills/verify-axstack/SKILL.md', 'README']);
  // Existing shared side against a new exclusive directory.
  hold(acq('s9', '--paths', '.agents'), 'shared-path conflict');
  ok(acq('s9', '--issues', '9', '--shared-paths', '.agents/skills/verify-axstack/SKILL.md'));
});

test('A1 exact-file shared paths: 040000, 120000 and 160000 entries, on-disk dirs and symlinks hold everywhere', () => {
  const sub = `${tmp}/sub-${++n}`;
  mkdirSync(sub);
  git(sub, 'init', '-qb', 'main');
  writeFileSync(`${sub}/f`, 'f\n');
  git(sub, 'add', '.');
  git(sub, 'commit', '-qm', 's');
  const x = repo();
  git(x.dir, 'submodule', 'add', '-q', sub, 'mod');
  symlinkSync('x', `${x.dir}/src/a/in`);
  git(x.dir, 'add', '.');
  git(x.dir, 'commit', '-qm', 'entries');
  const tip = git(x.dir, 'rev-parse', 'HEAD');
  ok(x.anchor());
  for (const [p, mode] of [['mod', '160000'], ['src/a/in', '120000'], ['docs', '040000'], ['src/a/in/z', '120000']]) {
    hold(x.acquire('n', '--coordinator-thread-id', 'crd', '--base-commit', tip, '--issues', '1', '--shared-paths', p), mode);
    hold(x.acquire('o', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1', '--shared-paths', p), mode);
  }
  hold(x.acquire('n', '--coordinator-thread-id', 'crd', '--issues', '1', '--shared-paths', 'README'), 'base');
  symlinkSync('README', `${x.dir}/ulink`);
  mkdirSync(`${x.dir}/udir`);
  hold(x.acquire('o', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1', '--shared-paths', 'ulink'), 'symlink');
  hold(x.acquire('o', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1', '--shared-paths', 'udir'), 'dir');
  expect(readdirSync(`${x.S}/claims`)).toEqual([]);
  ok(x.acquire('o', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/b', '--shared-paths', 'README',
    '--branches', 'feat/w'));
  const exp = (...args) => x.sc('expand', '--claim-id', 'o', '--generation', '1', '--owner-thread-id', DRV, ...args);
  hold(exp('--shared-paths', 'mod'), '160000');
  hold(exp('--shared-paths', 'ulink'), 'symlink');
  // Author enrollment validates the shared file inside the author checkout.
  const w = x.wt('w', 'feat/w', tip);
  rmSync(`${w}/README`);
  mkdirSync(`${w}/README`);
  const add = () => exp('--add-author-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/w',
    '--base-commit', tip, '--paths', 'src/b', '--shared-paths', 'README');
  hold(add(), 'dir');
  rmSync(`${w}/README`, { recursive: true });
  writeFileSync(`${w}/README`, 'r\n');
  ok(add());
  // bind validates reserved shared files inside the bound checkout.
  ok(x.acquire('b', '--coordinator-thread-id', 'crd', '--base-commit', tip, '--issues', '2', '--shared-paths', 'docs/d', '--pinned-branch', 'feat/bb'));
  const wb = x.wt('bb', 'feat/bb', tip);
  rmSync(`${wb}/docs/d`);
  symlinkSync('../README', `${wb}/docs/d`);
  const bind = () => x.sc('bind', '--claim-id', 'b', '--generation', '1', '--coordinator-thread-id', 'crd', '--driver-thread-id', 'driver-b', '--checkout-path', wb);
  hold(bind(), 'symlink');
  rmSync(`${wb}/docs/d`);
  writeFileSync(`${wb}/docs/d`, 'd\n');
  ok(bind());
});

test('A1 release --narrow turns repo-wide into paths and shared files, keeping PRs, branches and authors', () => {
  const { x, exp, rel, narrow, bytes } = a1(['--repo-wide']);
  ok(exp('--branches', 'feat/a1'));
  const w = x.wt('a1', 'feat/a1');
  ok(exp('--add-author-checkout', w, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1', '--branch', 'feat/a1',
    '--base-commit', x.base, '--paths', 'src/a'));
  ok(exp('--prs', '41:feat/a1'));
  const before = x.claim('c1').scopeRef;
  const frozen = bytes();
  hold(narrow('--paths', 'src', '--empty-scope'), 'exactly one');
  hold(rel('--paths', 'src'), '--narrow');
  hold(narrow('--paths', 'src', '--shared-paths', 'src/a/x'), 'overlaps');
  hold(narrow('--paths', 'src', '--shared-paths', 'docs'), '040000');
  hold(narrow('--empty-scope'), 'exceeds');
  hold(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', 'driver-9', '--narrow', '--paths', 'src'), 'actor');
  expect(bytes()).toBe(frozen);
  expect(ok(narrow('--paths', 'src', '--shared-paths', 'README')).out.action).toBe('narrow');
  const after = x.claim('c1').scopeRef;
  expect(after).toMatchObject({ repoWide: false, paths: ['src'], sharedPaths: ['README'], prs: before.prs, branches: before.branches,
    issues: before.issues, authorCheckouts: before.authorCheckouts, checkoutPath: before.checkoutPath });
  expect(ok(narrow('--paths', 'src', '--shared-paths', 'README')).out.action).toBe('replay');
  // Siblings admit immediately: a freed directory, and README shared mutually but never exclusively.
  ok(x.acquire('c2', '--owner-thread-id', 'driver-2', '--checkout-path', x.slot('c2'), '--paths', 'docs'));
  ok(x.acquire('c3', '--owner-thread-id', 'driver-3', '--checkout-path', x.slot('c3'), '--issues', '3', '--shared-paths', 'README'));
  hold(x.acquire('c4', '--owner-thread-id', 'driver-4', '--checkout-path', x.slot('c4'), '--paths', 'README'), 'shared-path conflict');
  // Narrowing never widens.
  hold(narrow('--paths', 'src', 'docs'), 'widen');
  hold(narrow('--paths', 'src', '--shared-paths', 'docs/d'), 'widen');
  // A narrowed scope that keeps no selector holds and advises --full.
  const y = a1(['--paths', 'src/a']);
  hold(y.narrow('--empty-scope', '--shared-paths', 'src/a/x'), '--full');
});

test('A1 release --narrow never promotes a shared file to exclusive paths in either of two independent stores', () => {
  for (const store of [a1(), a1()]) {
    const frozen = store.bytes();
    hold(store.narrow('--paths', 'src/a', 'README'), 'no-promotion');
    hold(store.narrow('--paths', 'README'), 'no-promotion');
    expect(store.bytes()).toBe(frozen);
    ok(store.narrow('--paths', 'src/a', '--shared-paths', 'README'));
  }
});

test('A1 release --narrow moves a file from a dropped directory into shared paths, never under a retained one', () => {
  const { x, narrow } = a1(['--paths', 'docs', 'src/a']);
  hold(narrow('--paths', 'docs', 'src/a', '--shared-paths', 'docs/d'), 'overlaps');
  ok(narrow('--paths', 'src/a', '--shared-paths', 'docs/d'));
  expect(x.claim('c1').scopeRef).toMatchObject({ paths: ['src/a'], sharedPaths: ['docs/d'], repoWide: false });
});

test('A1 a repo-wide author holds release --narrow with author-repo-wide until reassigned', () => {
  const { x, exp, narrow, bytes } = a1(['--repo-wide', '--branches', 'feat/rw']);
  const w = x.wt('rw', 'feat/rw');
  ok(exp('--add-author-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/rw',
    '--base-commit', x.base, '--repo-wide'));
  const frozen = bytes();
  hold(narrow('--paths', 'src'), 'author-repo-wide');
  expect(bytes()).toBe(frozen);
  ok(exp('--reassign-author-scope', 'k', '--thread-id', 't', '--paths', 'src/a', '--confirm-turn-ended'));
  ok(narrow('--paths', 'src'));
  expect(x.claim('c1').scopeRef.authorCheckouts.map((a) => [a.attemptKey, a.repoWide, a.paths])).toEqual([['k', false, ['src/a']]]);
});

test('A1 per-author shared files: only the assigned author writes them; empty-scope and sibling authors are blocked', () => {
  const { x, exp } = a1(['--paths', 'src/a', 'src/b', '--shared-paths', 'README', 'docs/d', '--branches', 'feat/a1', 'feat/a2', 'feat/a3']);
  const [w1, w2, w3] = [x.wt('s1', 'feat/a1'), x.wt('s2', 'feat/a2'), x.wt('s3', 'feat/a3')];
  const add = (p, k, branch, ...scope) => exp('--add-author-checkout', p, '--attempt-key', k, '--thread-id', `t-${k}`, '--proof-run-id',
    `p-${k}`, '--branch', branch, '--base-commit', x.base, ...scope);
  const turn = (k, tk) => {
    ok(exp('--authorize-author-turn', k, '--thread-id', `t-${k}`, '--turn-key', tk));
    ok(exp('--bind-author-run', k, '--thread-id', `t-${k}`, '--turn-key', tk, '--run-id', `r-${tk}`));
  };
  const wc = (p, k, branch, tk, mode, ...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV,
    '--writer-checkout', p, '--expected-writer-checkout', p, '--attempt-key', k, '--thread-id', `t-${k}`, '--turn-key', tk,
    '--run-id', `r-${tk}`, '--writer-branch', branch, '--writer-head', x.base, '--write-mode', mode, '--paths', ...paths);
  hold(add(w1, 'k1', 'feat/a1', '--repo-wide', '--shared-paths', 'README'), '--shared-paths');
  hold(add(w1, 'k1', 'feat/a1', '--paths', 'src/a', '--shared-paths', 'Cargo.lock'), 'exceed');
  ok(add(w1, 'k1', 'feat/a1', '--paths', 'src/a', '--shared-paths', 'README'));
  expect(ok(add(w1, 'k1', 'feat/a1', '--paths', 'src/a', '--shared-paths', 'README')).out.action).toBe('replay');
  hold(add(w2, 'k2', 'feat/a2', '--paths', 'src/b', '--shared-paths', 'README'), 'README');
  hold(add(w3, 'k3', 'feat/a3', '--empty-scope', '--shared-paths', 'docs/d'), '--shared-paths');
  ok(add(w2, 'k2', 'feat/a2', '--paths', 'src/b'));
  ok(add(w3, 'k3', 'feat/a3', '--empty-scope'));
  turn('k1', 'k1-1');
  turn('k2', 'k2-1');
  turn('k3', 'k3-1');
  ok(wc(w1, 'k1', 'feat/a1', 'k1-1', 'content', 'README', 'src/a/x'));
  hold(wc(w2, 'k2', 'feat/a2', 'k2-1', 'content', 'README'), 'outside');
  hold(wc(w3, 'k3', 'feat/a3', 'k3-1', 'content', 'README'), 'outside');
  hold(wc(w1, 'k1', 'feat/a1', 'k1-1', 'content', 'docs/d'), 'outside');
  hold(wc(w1, 'k1', 'feat/a1', 'k1-1', 'link-entry', 'README'), 'shared');
  hold(wc(w1, 'k1', 'feat/a1', 'k1-1', 'gitlink-entry', 'README'), 'shared');
  // A shared file that turned into a symlink or directory is no longer an exact file.
  rmSync(`${w1}/README`);
  symlinkSync('src/a/x', `${w1}/README`);
  hold(wc(w1, 'k1', 'feat/a1', 'k1-1', 'content', 'README'), 'symlink');
  rmSync(`${w1}/README`);
  writeFileSync(`${w1}/README`, 'r\n');
  // Hand the shared file from k1 to k2: one author at a time.
  hold(exp('--reassign-author-scope', 'k2', '--thread-id', 't-k2', '--paths', 'src/b', '--shared-paths', 'README', '--confirm-turn-ended'), 'README');
  ok(exp('--reassign-author-scope', 'k1', '--thread-id', 't-k1', '--paths', 'src/a', '--confirm-turn-ended'));
  ok(exp('--reassign-author-scope', 'k2', '--thread-id', 't-k2', '--paths', 'src/b', '--shared-paths', 'README', '--confirm-turn-ended'));
  turn('k1', 'k1-2');
  turn('k2', 'k2-2');
  ok(wc(w2, 'k2', 'feat/a2', 'k2-2', 'content', 'README', 'src/b/y'));
  hold(wc(w1, 'k1', 'feat/a1', 'k1-2', 'content', 'README'), 'outside');
  hold(exp('--reassign-author-scope', 'k3', '--thread-id', 't-k3', '--empty-scope', '--shared-paths', 'docs/d', '--confirm-turn-ended'), '--shared-paths');
});

test('A1 v0.97.0 claims without shared, released, transfer or owner-history fields replay and operate unchanged', () => {
  const x = repo();
  ok(x.anchor());
  const file = `${x.S}/claims/c1.json`;
  const legacy = () => {
    const c = x.claim('c1');
    for (const key of ['transfer', 'ownerHistory', 'cancelledTransfers']) delete c[key];
    for (const key of ['sharedPaths', 'releasedPaths', 'releasedSharedPaths']) delete c.scopeRef[key];
    for (const a of c.scopeRef.authorCheckouts) delete a.sharedPaths;
    writeFileSync(file, `${JSON.stringify(c, null, 2)}\n`);
    return readFileSync(file, 'utf8');
  };
  const args = ['--owner-thread-id', DRV, '--checkout-path', x.dir, '--repo-wide', '--branches', 'main', 'feat/l'];
  ok(x.acquire('c1', ...args));
  let frozen = legacy();
  expect(frozen).not.toContain('sharedPaths');
  expect(ok(x.acquire('c1', ...args)).out.action).toBe('replay');
  ok(x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir));
  hold(x.acquire('c2', '--owner-thread-id', 'driver-2', '--checkout-path', x.slot('c2'), '--paths', 'docs'), 'repo-wide conflict');
  expect(readFileSync(file, 'utf8')).toBe(frozen);
  const exp = (...more) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...more);
  const w = x.wt('l', 'feat/l');
  const add = () => exp('--add-author-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/l',
    '--base-commit', x.base, '--paths', 'src/a');
  ok(add());
  frozen = legacy();
  expect(ok(add()).out.action).toBe('replay');
  expect(readFileSync(file, 'utf8')).toBe(frozen);
  ok(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--narrow', '--paths', 'src'));
  const c = x.claim('c1');
  // Default fields keep the v0.98.0 serialized shape, so a rewritten ordinary claim still replays after rollback.
  expect(c.scopeRef).toMatchObject({ repoWide: false, paths: ['src'] });
  expectRollbackShape(c);
  ok(x.acquire('c2', '--owner-thread-id', 'driver-2', '--checkout-path', x.slot('c2'), '--paths', 'docs'));
});

// ---- A1 r2: rollback shape, validated retries and pinned author bases -----------------------------
const NEW_CLAIM_KEYS = ['transfer', 'ownerHistory', 'cancelledTransfers'];
const NEW_SCOPE_KEYS = ['sharedPaths', 'releasedPaths', 'releasedSharedPaths'];
function expectRollbackShape(c) {
  expect(Object.keys(c).filter((k) => NEW_CLAIM_KEYS.includes(k))).toEqual([]);
  expect(Object.keys(c.scopeRef).filter((k) => NEW_SCOPE_KEYS.includes(k))).toEqual([]);
  expect(c.scopeRef.authorCheckouts.filter((a) => 'sharedPaths' in a).map((a) => a.attemptKey)).toEqual([]);
}

test('A1 r2 ordinary claims and authors keep the v0.98.0 serialized shape; only real shared scope adds fields', () => {
  const { x, exp, narrow } = a1(['--paths', 'src/a', 'src/b', '--branches', 'feat/a1']);
  expectRollbackShape(x.claim('c1'));
  ok(exp('--paths', 'src/a'));
  const w = x.wt('a1', 'feat/a1');
  ok(exp('--add-author-checkout', w, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1', '--branch', 'feat/a1',
    '--base-commit', x.base, '--paths', 'src/a'));
  expectRollbackShape(x.claim('c1'));
  ok(exp('--shared-paths', 'README'));
  ok(exp('--reassign-author-scope', 'k1', '--thread-id', 't1', '--paths', 'src/a', '--shared-paths', 'README', '--confirm-turn-ended'));
  expect(x.claim('c1').scopeRef.sharedPaths).toEqual(['README']);
  expect(x.claim('c1').scopeRef.authorCheckouts[0].sharedPaths).toEqual(['README']);
  // Revert drain: reassign the author off the shared file, then narrow the claim's shared files away.
  ok(exp('--reassign-author-scope', 'k1', '--thread-id', 't1', '--paths', 'src/a', '--confirm-turn-ended'));
  ok(narrow('--paths', 'src/a', 'src/b'));
  expectRollbackShape(x.claim('c1'));
});

test('A1 r2 identical retries revalidate current shared files and conflicts before replaying', () => {
  // release --narrow.
  const n1 = a1();
  ok(n1.narrow('--paths', 'src/a', '--shared-paths', 'README'));
  rmSync(`${n1.x.dir}/README`);
  mkdirSync(`${n1.x.dir}/README`);
  hold(n1.narrow('--paths', 'src/a', '--shared-paths', 'README'), 'dir');
  rmSync(`${n1.x.dir}/README`, { recursive: true });
  writeFileSync(`${n1.x.dir}/README`, 'r\n');
  expect(ok(n1.narrow('--paths', 'src/a', '--shared-paths', 'README')).out.action).toBe('replay');
  // acquire.
  const x = repo();
  ok(x.anchor());
  const acq = () => x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', '--shared-paths', 'docs/d');
  ok(acq());
  rmSync(`${x.dir}/docs/d`);
  symlinkSync('../README', `${x.dir}/docs/d`);
  hold(acq(), 'symlink');
  rmSync(`${x.dir}/docs/d`);
  writeFileSync(`${x.dir}/docs/d`, 'd\n');
  expect(ok(acq()).out.action).toBe('replay');
  // bind.
  ok(x.acquire('b', '--coordinator-thread-id', 'crd', '--base-commit', x.base, '--issues', '2', '--shared-paths', 'README', '--pinned-branch', 'feat/bb'));
  const wb = x.wt('bb', 'feat/bb');
  const bind = () => x.sc('bind', '--claim-id', 'b', '--generation', '1', '--coordinator-thread-id', 'crd', '--driver-thread-id', 'driver-b', '--checkout-path', wb);
  ok(bind());
  rmSync(`${wb}/README`);
  mkdirSync(`${wb}/README`);
  hold(bind(), 'dir');
  rmSync(`${wb}/README`, { recursive: true });
  writeFileSync(`${wb}/README`, 'r\n');
  expect(ok(bind()).out.action).toBe('replay');
  // author enrollment.
  const exp = (...args) => x.sc('expand', '--claim-id', 'b', '--generation', '1', '--owner-thread-id', 'driver-b', ...args);
  ok(exp('--paths', 'src/b', '--branches', 'feat/ab'));
  const wa = x.wt('ab', 'feat/ab');
  const add = () => exp('--add-author-checkout', wa, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/ab',
    '--base-commit', x.base, '--paths', 'src/b', '--shared-paths', 'README');
  ok(add());
  rmSync(`${wa}/README`);
  mkdirSync(`${wa}/README`);
  hold(add(), 'dir');
  rmSync(`${wa}/README`, { recursive: true });
  writeFileSync(`${wa}/README`, 'r\n');
  expect(ok(add()).out.action).toBe('replay');
});

test('A1 r2 author shared files are validated at the pinned base commit and at the current writer HEAD', () => {
  const x = repo();
  // Pinned base B has glue/ as a directory; the later proof commit P turns glue into a regular file.
  mkdirSync(`${x.dir}/glue`);
  writeFileSync(`${x.dir}/glue/f`, 'f\n');
  git(x.dir, 'add', '.');
  git(x.dir, 'commit', '-qm', 'glue dir');
  const B = git(x.dir, 'rev-parse', 'HEAD');
  rmSync(`${x.dir}/glue`, { recursive: true });
  writeFileSync(`${x.dir}/glue`, 'g\n');
  git(x.dir, 'add', '-A');
  git(x.dir, 'commit', '-qm', 'glue file');
  const P = git(x.dir, 'rev-parse', 'HEAD');
  ok(x.anchor());
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', 'src/b', '--shared-paths', 'glue',
    '--branches', 'feat/a1', 'feat/a2'));
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  // Fresh enrollment: proof checkout at P (regular file), pinned writer base B (040000 directory).
  const proof = `${tmp}/wt-${n}-proof`;
  git(x.dir, 'worktree', 'add', '-q', '--detach', proof, P);
  const add = (...scope) => exp('--add-author-checkout', proof, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1',
    '--branch', 'feat/a1', '--base-commit', B, ...scope);
  hold(add('--paths', 'src/a', '--shared-paths', 'glue'), '040000');
  expect(x.claim('c1').scopeRef.authorCheckouts).toEqual([]);
  // Reassignment checks the pinned base too.
  ok(add('--paths', 'src/a'));
  hold(exp('--reassign-author-scope', 'k1', '--thread-id', 't1', '--paths', 'src/a', '--shared-paths', 'glue', '--confirm-turn-ended'), '040000');
  // Reassignment at the current writer HEAD: base P is a file, but the writer branch turned glue into a directory.
  const w2 = x.wt('a2', 'feat/a2', P);
  ok(exp('--add-author-checkout', w2, '--attempt-key', 'k2', '--thread-id', 't2', '--proof-run-id', 'p2', '--branch', 'feat/a2',
    '--base-commit', P, '--paths', 'src/b'));
  rmSync(`${w2}/glue`);
  mkdirSync(`${w2}/glue`);
  writeFileSync(`${w2}/glue/f`, 'f\n');
  git(w2, 'add', '-A');
  git(w2, 'commit', '-qm', 'glue dir again');
  hold(exp('--reassign-author-scope', 'k2', '--thread-id', 't2', '--paths', 'src/b', '--shared-paths', 'glue', '--confirm-turn-ended'), '040000');
  expect(x.claim('c1').scopeRef.authorCheckouts.map((a) => a.attemptKey)).toEqual(['k1', 'k2']);
});

// ---- A1 r3: writer checks validate shared files at the pinned base and the committed HEAD -------
test('A1 r3 pre-switch holds when an enrolled shared file is a 040000 directory at the pinned base', () => {
  const x = repo();
  mkdirSync(`${x.dir}/glue`);
  writeFileSync(`${x.dir}/glue/f`, 'f\n');
  git(x.dir, 'add', '.');
  git(x.dir, 'commit', '-qm', 'glue dir');
  const B = git(x.dir, 'rev-parse', 'HEAD');
  rmSync(`${x.dir}/glue`, { recursive: true });
  writeFileSync(`${x.dir}/glue`, 'g\n');
  git(x.dir, 'add', '-A');
  git(x.dir, 'commit', '-qm', 'glue file');
  const P = git(x.dir, 'rev-parse', 'HEAD');
  ok(x.anchor());
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', '--shared-paths', 'glue', '--branches', 'feat/a1'));
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  const proof = `${tmp}/wt-${n}-proof`;
  git(x.dir, 'worktree', 'add', '-q', '--detach', proof, P);
  ok(exp('--add-author-checkout', proof, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1', '--branch', 'feat/a1',
    '--base-commit', P, '--paths', 'src/a', '--shared-paths', 'glue'));
  // An enrollment recorded before pinned-base validation existed: proof HEAD P has a file, pinned base B a directory.
  const c = x.claim('c1');
  c.scopeRef.authorCheckouts[0].baseCommit = B;
  writeFileSync(`${x.S}/claims/c1.json`, `${JSON.stringify(c, null, 2)}\n`);
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk'));
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk', '--run-id', 'R1'));
  const pre = (...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', proof,
    '--expected-writer-checkout', proof, '--attempt-key', 'k1', '--thread-id', 't1', '--turn-key', 'tk', '--run-id', 'R1',
    '--pre-switch', '--proof-head', P, '--proposed-branch', 'feat/a1', '--base-commit', B, '--paths', ...paths);
  ok(pre('src/a/x'));
  hold(pre('glue'), '040000');
});

test('A1 r3 writer check holds on a shared file that is a 040000 directory at HEAD with no on-disk leaf (sparse)', () => {
  const x = repo();
  writeFileSync(`${x.dir}/glue`, 'g\n');
  git(x.dir, 'add', '.');
  git(x.dir, 'commit', '-qm', 'glue file');
  const P = git(x.dir, 'rev-parse', 'HEAD');
  ok(x.anchor());
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', '--shared-paths', 'glue', '--branches', 'feat/s'));
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  const w = x.wt('s', 'feat/s', P);
  ok(exp('--add-author-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/s',
    '--base-commit', P, '--paths', 'src/a', '--shared-paths', 'glue'));
  ok(exp('--authorize-author-turn', 'k', '--thread-id', 't', '--turn-key', 'tk'));
  ok(exp('--bind-author-run', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R'));
  rmSync(`${w}/glue`);
  mkdirSync(`${w}/glue`);
  writeFileSync(`${w}/glue/f`, 'f\n');
  git(w, 'add', '-A');
  git(w, 'commit', '-qm', 'glue becomes a directory');
  const H = git(w, 'rev-parse', 'HEAD');
  git(w, 'sparse-checkout', 'set', '--no-cone', '/src/');
  expect(existsSync(`${w}/glue`)).toBe(false);
  const wc = (...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', w,
    '--expected-writer-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R',
    '--writer-branch', 'feat/s', '--writer-head', H, '--paths', ...paths);
  ok(wc('src/a/x'));
  hold(wc('glue'), '040000');
});

// ---- A1 r4: a committed non-directory ancestor makes a shared file unusable ---------------------
test('A1 r4 a committed regular-file ancestor of a shared file holds enrollment, pre-switch and sparse writer checks', () => {
  const x = repo();
  // Pinned base B has glue as a 100644 file; the proof commit P has glue/ as a directory holding glue/file.
  writeFileSync(`${x.dir}/glue`, 'g\n');
  git(x.dir, 'add', '.');
  git(x.dir, 'commit', '-qm', 'glue file');
  const B = git(x.dir, 'rev-parse', 'HEAD');
  rmSync(`${x.dir}/glue`);
  mkdirSync(`${x.dir}/glue`);
  writeFileSync(`${x.dir}/glue/file`, 'f\n');
  git(x.dir, 'add', '-A');
  git(x.dir, 'commit', '-qm', 'glue dir');
  const P = git(x.dir, 'rev-parse', 'HEAD');
  ok(x.anchor());
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', 'src/b', '--shared-paths', 'glue/file',
    '--branches', 'feat/a1', 'feat/s'));
  // Claim-level validation at a base commit inherits the rule too.
  hold(x.acquire('r', '--coordinator-thread-id', 'crd', '--base-commit', B, '--issues', '9', '--shared-paths', 'glue/file'), '100644');
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  // Fresh enrollment: proof checkout at P, pinned base B.
  const proof = `${tmp}/wt-${n}-proof`;
  git(x.dir, 'worktree', 'add', '-q', '--detach', proof, P);
  const add = (base) => exp('--add-author-checkout', proof, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1',
    '--branch', 'feat/a1', '--base-commit', base, '--paths', 'src/a', '--shared-paths', 'glue/file');
  hold(add(B), '100644');
  // Pre-switch on an enrollment recorded before this rule: proof P, pinned base B.
  ok(add(P));
  const c = x.claim('c1');
  c.scopeRef.authorCheckouts[0].baseCommit = B;
  writeFileSync(`${x.S}/claims/c1.json`, `${JSON.stringify(c, null, 2)}\n`);
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk'));
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk', '--run-id', 'R1'));
  const pre = (...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', proof,
    '--expected-writer-checkout', proof, '--attempt-key', 'k1', '--thread-id', 't1', '--turn-key', 'tk', '--run-id', 'R1',
    '--pre-switch', '--proof-head', P, '--proposed-branch', 'feat/a1', '--base-commit', B, '--paths', ...paths);
  ok(pre('src/a/x'));
  hold(pre('glue/file'), '100644');
  // Sparse writer: HEAD turns glue back into a file and the sparse checkout leaves no glue on disk.
  ok(exp('--reassign-author-scope', 'k1', '--thread-id', 't1', '--paths', 'src/a', '--confirm-turn-ended'));
  const w = x.wt('s', 'feat/s', P);
  ok(exp('--add-author-checkout', w, '--attempt-key', 'k2', '--thread-id', 't2', '--proof-run-id', 'p2', '--branch', 'feat/s',
    '--base-commit', P, '--paths', 'src/b', '--shared-paths', 'glue/file'));
  ok(exp('--authorize-author-turn', 'k2', '--thread-id', 't2', '--turn-key', 'tk2'));
  ok(exp('--bind-author-run', 'k2', '--thread-id', 't2', '--turn-key', 'tk2', '--run-id', 'R2'));
  rmSync(`${w}/glue`, { recursive: true });
  writeFileSync(`${w}/glue`, 'g\n');
  git(w, 'add', '-A');
  git(w, 'commit', '-qm', 'glue file again');
  const H = git(w, 'rev-parse', 'HEAD');
  git(w, 'sparse-checkout', 'set', '--no-cone', '/src/');
  expect(existsSync(`${w}/glue`)).toBe(false);
  const wc = (...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', w,
    '--expected-writer-checkout', w, '--attempt-key', 'k2', '--thread-id', 't2', '--turn-key', 'tk2', '--run-id', 'R2',
    '--writer-branch', 'feat/s', '--writer-head', H, '--paths', ...paths);
  ok(wc('src/b/y'));
  hold(wc('glue/file'), '100644');
});

// ---- A2: watching claim state, turn revocation and --reactivate ----------------------------------
function a2(scope = ['--paths', 'src/a', 'src/b', '--shared-paths', 'README', '--prs', '41:feat/w']) {
  const t = a1(scope);
  t.watch = (...args) => t.rel('--to-watching', '--confirm-no-live-writer', ...args);
  t.react = (...args) => t.exp('--reactivate', ...args);
  t.driverCheck = () => t.x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--checkout-path', t.x.dir);
  return t;
}

test('A2 help discloses --to-watching, --reactivate, claim-watching and released scope', () => {
  const r = run('--help');
  for (const word of ['--to-watching', '--reactivate', 'claim-watching', 'releasedPaths', 'releasedSharedPaths', 'revokedBeforeTurn']) {
    expect(r.out, word).toContain(word);
  }
});

test('A2 release --to-watching holds on repo-wide, no PR, a pending turn, a missing confirmation or a pending transfer', () => {
  const rw = a2(['--repo-wide', '--prs', '41:feat/w']);
  const frozen = rw.bytes();
  hold(rw.watch(), '--narrow');
  expect(rw.bytes()).toBe(frozen);
  const nopr = a2(['--paths', 'src/a', '--branches', 'feat/w']);
  hold(nopr.watch(), '--full');
  const t = a2();
  hold(t.rel('--to-watching'), '--confirm-no-live-writer');
  hold(t.rel('--to-watching', '--confirm-no-live-writer', '--paths', 'src/a'), '--narrow');
  const w = t.x.wt('a', 'feat/a');
  ok(t.exp('--branches', 'feat/a'));
  ok(t.exp('--add-author-checkout', w, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1', '--branch', 'feat/a',
    '--base-commit', t.x.base, '--paths', 'src/a'));
  ok(t.exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk1'));
  const before = t.bytes();
  hold(t.watch(), 'turn');
  expect(t.bytes()).toBe(before);
  ok(t.exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk1', '--run-id', 'R1'));
  const c = t.x.claim('c1');
  c.transfer = { fromThreadId: DRV, toThreadId: 'd2', transferKey: 'x', coordinatorThreadId: null };
  writeFileSync(`${t.x.S}/claims/c1.json`, `${JSON.stringify(c, null, 2)}\n`);
  hold(t.watch(), 'transfer-pending');
});

test('A2 release --to-watching releases path scope, keeps selectors and authors, and replays', () => {
  const { x, watch, exp, bytes } = a2();
  hold(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', 'driver-9', '--to-watching',
    '--confirm-no-live-writer'), 'actor');
  const before = x.claim('c1');
  expect(ok(watch()).out.action).toBe('to-watching');
  const after = x.claim('c1');
  expect(after.state).toBe('watching');
  expect(after.scopeRef).toMatchObject({ paths: [], releasedPaths: ['src/a', 'src/b'], releasedSharedPaths: ['README'],
    prs: before.scopeRef.prs, branches: before.scopeRef.branches, repoWide: false });
  expect(Object.keys(after.scopeRef)).not.toContain('sharedPaths');
  const frozen = bytes();
  expect(ok(watch()).out.action).toBe('replay');
  expect(bytes()).toBe(frozen);
  // Selectors still conflict while watching.
  hold(x.acquire('c9', '--owner-thread-id', 'driver-9', '--checkout-path', x.slot('c9'), '--prs', '41:feat/w'), 'pr conflict');
  hold(exp('--branches', 'feat/z'), 'claim-watching');
});

test('A2 state matrix while watching: siblings admit, writers and non-reactivate expands hold, drops and --full proceed', () => {
  const { x, exp, rel, watch, react, driverCheck, narrow } = a2(['--paths', 'src/a', '--shared-paths', 'README', '--prs', '41:feat/w', '--branches', 'main']);
  ok(watch());
  // A sibling admits the released feature path and takes README exclusively at once.
  ok(x.acquire('c2', '--owner-thread-id', 'driver-2', '--checkout-path', x.slot('c2'), '--paths', 'src/a/x', 'README'));
  for (const args of [['--branches', 'feat/z'], ['--issues', '7'], ['--shared-paths', 'docs/d'],
    ['--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk']]) hold(exp(...args), 'claim-watching');
  hold(narrow('--paths', 'src/a'), 'claim-watching');
  hold(react('--paths', 'src/a', '--branches', 'feat/z'), 'scope');
  const d = ok(driverCheck());
  expect(d.out.terms).toContainEqual({ id: 'state', status: 'pass', evidence: 'watching' });
  hold(x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', x.slot('w'),
    '--expected-writer-checkout', x.slot('w'), '--attempt-key', 'k1', '--thread-id', 't1', '--turn-key', 'tk', '--run-id', 'R1',
    '--writer-branch', 'slot/w', '--writer-head', x.base, '--paths', 'src/a/x'), 'claim-watching');
  ok(rel('--drop-branch', 'main'));
  // Dropping the last PR keeps its head branch as the selector; dropping that last selector advises --full.
  ok(rel('--drop-pr', '41'));
  expect(x.claim('c1')).toMatchObject({ state: 'watching', scopeRef: { prs: [], branches: ['feat/w'] } });
  hold(rel('--drop-branch', 'feat/w'), '--full');
  expect(x.claim('c1').scopeRef.branches).toEqual(['feat/w']);
  expect(ok(rel('--full')).out.action).toBe('full');
  expect(x.retired()).toContainEqual({ claimId: 'c1', generation: 1, repositoryId: 'github.com/acme/widget' });
});

test('A2 --reactivate needs a fresh authorized turn: a pre-watching bound run holds turn', () => {
  const { x, exp, author, turn, wc } = fence();
  const w = author('a1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  turn('k1', 't1', 'tk1', 'R1');
  ok(wc(w, 'k1', 't1', 'tk1', 'R1', 'feat/a1', x.base, 'src/a/x'));
  ok(exp('--prs', '41:feat/a1'));
  const rel = (...args) => x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  ok(rel('--to-watching', '--confirm-no-live-writer'));
  expect(x.claim('c1').scopeRef.authorCheckouts[0].revokedBeforeTurn).toBe(1);
  hold(wc(w, 'k1', 't1', 'tk1', 'R1', 'feat/a1', x.base, 'src/a/x'), 'claim-watching');
  // The retained author's paths must fit the reactivated subset.
  hold(exp('--reactivate', '--paths', 'src/b'), 'exceeds');
  expect(x.claim('c1').state).toBe('watching');
  expect(ok(exp('--reactivate', '--paths', 'src/a', 'src/b', 'docs')).out.action).toBe('reactivate');
  hold(wc(w, 'k1', 't1', 'tk1', 'R1', 'feat/a1', x.base, 'src/a/x'), 'turn');
  hold(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk1', '--run-id', 'R1'), 'turn');
  turn('k1', 't1', 'tk2', 'R2');
  ok(wc(w, 'k1', 't1', 'tk2', 'R2', 'feat/a1', x.base, 'src/a/x'));
});

test('A2 --reactivate restores a subset of the released scope and keeps v0.98.0 shape on disk', () => {
  const empty = a2(['--paths', 'src/a', 'src/b', '--prs', '41:feat/w']);
  ok(empty.watch());
  ok(empty.react('--paths', 'src/a'));
  const c = empty.x.claim('c1');
  expect(c.state).toBe('active');
  expect(c.scopeRef).toMatchObject({ paths: ['src/a'] });
  for (const k of ['sharedPaths', 'releasedPaths', 'releasedSharedPaths']) expect(Object.keys(c.scopeRef)).not.toContain(k);
  hold(empty.react('--paths', 'src/a'), 'watching claim');
  const full = a2();
  ok(full.watch());
  hold(full.react(), 'exactly one');
  hold(full.react('--paths', 'docs'), 'scope');
  hold(full.react('--paths', 'src'), 'scope');
  hold(full.react('--paths', 'src/a', '--shared-paths', 'docs/d'), 'scope');
  expect(full.rel('--to-watching', '--reactivate').code).toBe(1);
  expect(full.x.claim('c1').state).toBe('watching');
  ok(full.react('--paths', 'src/a', 'src/b', '--shared-paths', 'README'));
  expect(full.x.claim('c1').scopeRef).toMatchObject({ paths: ['src/a', 'src/b'], sharedPaths: ['README'] });
  expect(Object.keys(full.x.claim('c1').scopeRef)).not.toContain('releasedPaths');
  const none = a2();
  ok(none.watch());
  ok(none.react('--empty-scope'));
  expect(none.x.claim('c1')).toMatchObject({ state: 'active', scopeRef: { paths: [], prs: [{ pr: 41, headBranch: 'feat/w' }] } });
});

test('A2 --reactivate rejects a shared file that became a symlink, directory or gitlink while watching', () => {
  const cases = [
    ['symlink', (d) => { rmSync(`${d}/README`); symlinkSync('src/a/x', `${d}/README`); }],
    ['dir', (d) => { rmSync(`${d}/README`); mkdirSync(`${d}/README`); }],
    ['160000', (d) => {
      git(d, 'update-index', '--cacheinfo', `160000,${git(d, 'rev-parse', 'HEAD')},README`);
      git(d, 'commit', '-qm', 'gitlink README');
    }],
  ];
  for (const [word, mutate] of cases) {
    const t = a2();
    ok(t.watch());
    mutate(t.x.dir);
    const frozen = t.bytes();
    hold(t.react('--paths', 'src/a', '--shared-paths', 'README'), word);
    expect(t.bytes()).toBe(frozen);
    ok(t.react('--paths', 'src/a'));
  }
});

test('A2 --reactivate holds conflict and stays watching when a sibling took the released paths', () => {
  const { x, watch, react, bytes } = a2();
  ok(watch());
  ok(x.acquire('c2', '--owner-thread-id', 'driver-2', '--checkout-path', x.slot('c2'), '--paths', 'src/a', 'README'));
  const frozen = bytes();
  hold(react('--paths', 'src/a'), 'path conflict');
  hold(react('--paths', 'src/b', '--shared-paths', 'README'), 'shared-path conflict');
  expect(bytes()).toBe(frozen);
  expect(x.claim('c1').state).toBe('watching');
  ok(react('--paths', 'src/b'));
  expect(x.claim('c1').scopeRef.paths).toEqual(['src/b']);
});

test('A2 r2 --reactivate rejects sibling expand operations, their operands and a bare --paths with no write', () => {
  const { x, exp, author } = fence();
  author('a1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk1'));
  ok(exp('--prs', '41:feat/a1'));
  const bytes = () => readFileSync(`${x.S}/claims/c1.json`, 'utf8');
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk1', '--run-id', 'R1'));
  ok(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--to-watching', '--confirm-no-live-writer'));
  const frozen = bytes();
  const w2 = x.wt('a2', 'feat/a2');
  for (const op of [
    ['--add-author-checkout', w2, '--attempt-key', 'k2', '--thread-id', 't2', '--proof-run-id', 'p2', '--branch', 'feat/a2', '--base-commit', x.base],
    ['--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk2'],
    ['--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk2', '--run-id', 'R2'],
    ['--retire-unsubmitted-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk1', '--confirm-non-submission'],
    ['--reassign-author-scope', 'k1', '--thread-id', 't1', '--confirm-turn-ended'],
    ['--thread-id', 't1'],
  ]) {
    hold(exp('--reactivate', '--paths', 'src/a', ...op), '--reactivate');
    expect(bytes()).toBe(frozen);
  }
  hold(exp('--reactivate', '--paths'), '--empty-scope');
  hold(exp('--reactivate', '--paths', 'src/a', '--shared-paths'), '--shared-paths');
  expect(bytes()).toBe(frozen);
  expect(x.claim('c1').state).toBe('watching');
  ok(exp('--reactivate', '--paths', 'src/a'));
});

test('A2 r2 watching claims retire authors, drop the PR and release --full', () => {
  const { x, exp, author } = fence();
  const w = author('a1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  ok(exp('--prs', '41:feat/a1'));
  const rel = (...args) => x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  ok(rel('--to-watching', '--confirm-no-live-writer'));
  hold(rel('--full'), 'drop author checkouts');
  const drop = () => rel('--drop-author-checkout', w, '--drop-reason', 'prototype', '--attempt-key', 'k1', '--thread-id', 't1',
    '--proof-run-id', 'p1');
  hold(drop(), 'present');
  git(x.dir, 'worktree', 'remove', '--force', w);
  ok(drop());
  expect(x.claim('c1')).toMatchObject({ state: 'watching', scopeRef: { authorCheckouts: [] } });
  hold(rel('--full'), 'close PRs');
  ok(rel('--drop-pr', '41'));
  expect(ok(rel('--full')).out.action).toBe('full');
  expect(x.retired()).toContainEqual({ claimId: 'c1', generation: 1, repositoryId: 'github.com/acme/widget' });
});

test('A2 r2 a --to-watching replay reruns the conflict check against retained selectors with no write', () => {
  const { x, watch, bytes } = a2(['--paths', 'src/a', '--prs', '41:feat/w', '--issues', '7']);
  ok(watch());
  ok(x.acquire('c2', '--owner-thread-id', 'driver-2', '--checkout-path', x.slot('c2'), '--issues', '8'));
  // Seed a conflicting retained selector the CLI would never admit (a hand-restored or racing store).
  const c2 = x.claim('c2');
  c2.scopeRef.issues = ['7', '8'];
  writeFileSync(`${x.S}/claims/c2.json`, `${JSON.stringify(c2, null, 2)}\n`);
  const frozen = bytes();
  hold(watch(), 'issue conflict');
  expect(bytes()).toBe(frozen);
});

test('A2 r2 help names the receipt required by a pre-pr-failed author drop', () => {
  expect(run('--help').out).toContain('--pre-pr-failed-receipt <json> (required with pre-pr-failed)');
});

// ---- A3: two-phase claim transfer ---------------------------------------------------------------
const D2 = 'driver-2';
const CRD = 'coord-1';
function a3(scope = ['--paths', 'src/a', 'src/b', 'docs', '--prs', '41:feat/w', '--branches', 'main']) {
  const t = a1(scope);
  const { x } = t;
  const ID = ['--claim-id', 'c1', '--generation', '1'];
  t.tr = (...args) => x.sc('transfer', ...ID, ...args);
  t.offer = (k = 'k1', to = D2, ...more) => t.tr('--owner-thread-id', DRV, '--to-thread-id', to, '--transfer-key', k, '--confirm-no-live-writer', ...more);
  t.accept = (k = 'k1', tid = D2, cp = x.dir) => t.tr('--accept', '--thread-id', tid, '--transfer-key', k, '--checkout-path', cp);
  t.cancel = (k = 'k1', owner = DRV) => t.tr('--cancel', '--owner-thread-id', owner, '--transfer-key', k);
  t.receipt = (k = 'k1', successor = D2, extra = {}) => JSON.stringify({ basis: 'non-acceptance', evidence: 'successor run failed before accept',
    successorThreadId: successor, transferKey: k, ambiguousSends: false, ...extra });
  t.ccancel = (crd, k = 'k1', receipt = t.receipt(k)) => t.tr('--cancel', '--coordinator-thread-id', crd, '--transfer-key', k,
    '--transfer-non-accept-receipt', receipt);
  t.driverCheck = (owner = DRV) => x.sc('check', ...ID, '--owner', owner, '--checkout-path', x.dir);
  t.as = (owner) => ({
    exp: (...args) => x.sc('expand', ...ID, '--owner-thread-id', owner, ...args),
    rel: (...args) => x.sc('release', ...ID, '--owner-thread-id', owner, ...args),
  });
  return t;
}
const coordClaim = () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('c1', '--coordinator-thread-id', CRD, '--paths', 'src/a', '--prs', '41:feat/w', '--branches', 'main', '--base-commit', x.base));
  ok(x.sc('bind', '--claim-id', 'c1', '--generation', '1', '--coordinator-thread-id', CRD, '--driver-thread-id', DRV, '--checkout-path', x.dir));
  return x;
};

test('A3 help discloses transfer offer, accept, cancel, receipts, history fields and transfer-pending', () => {
  const r = run('--help');
  for (const word of ['transfer', '--to-thread-id', '--transfer-key', '--accept', '--cancel', '--transfer-non-accept-receipt',
    '"basis":"non-acceptance"', 'successorThreadId', 'ownerHistory', 'cancelledTransfers', 'transfer-pending', 'revokedBeforeTurn',
    'release --stale']) expect(r.out, word).toContain(word);
});

test('A3 offer freezes expand, release, writer check and Driver check with transfer-pending; --stale still releases', () => {
  const { x, offer, driverCheck, exp, rel, bytes } = a3();
  ok(x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir));
  expect(ok(offer()).out.action).toBe('offer');
  expect(x.claim('c1').transfer).toEqual({ fromThreadId: DRV, toThreadId: D2, transferKey: 'k1', coordinatorThreadId: null });
  const frozen = bytes();
  for (const r of [exp('--branches', 'feat/z'), exp('--shared-paths', 'README'), rel('--drop-pr', '41'), rel('--full'),
    rel('--narrow', '--paths', 'src/a'), rel('--to-watching', '--confirm-no-live-writer'), driverCheck(),
    x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', x.slot('w'),
      '--expected-writer-checkout', x.slot('w'), '--attempt-key', 'k1', '--thread-id', 't1', '--turn-key', 'tk', '--run-id', 'R1',
      '--writer-branch', 'slot/w', '--writer-head', x.base, '--paths', 'src/a/x')]) hold(r, 'transfer-pending');
  expect(bytes()).toBe(frozen);
  expect(ok(x.sc('release', '--stale', 'c1', '1', '--confirm-no-live-writer', '--confirm-no-retained-authors')).out.action).toBe('stale');
});

test('A3 offer holds on a missing confirmation, self transfer, foreign owner, pending turn or a second offer; exact replay', () => {
  const { x, exp, author } = fence();
  const ID = ['--claim-id', 'c1', '--generation', '1'];
  const offer = (...args) => x.sc('transfer', ...ID, '--transfer-key', 'k1', ...args);
  const bytes = () => readFileSync(`${x.S}/claims/c1.json`, 'utf8');
  const frozen = bytes();
  hold(offer('--owner-thread-id', DRV, '--to-thread-id', D2), '--confirm-no-live-writer');
  hold(offer('--owner-thread-id', DRV, '--to-thread-id', DRV, '--confirm-no-live-writer'), 'differ');
  hold(offer('--owner-thread-id', 'driver-9', '--to-thread-id', D2, '--confirm-no-live-writer'), 'actor');
  author('a1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk1'));
  const pending = bytes();
  hold(offer('--owner-thread-id', DRV, '--to-thread-id', D2, '--confirm-no-live-writer'), 'turn');
  expect(bytes()).toBe(pending);
  expect(frozen).not.toContain('transfer-mismatch');
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk1', '--run-id', 'R1'));
  ok(offer('--owner-thread-id', DRV, '--to-thread-id', D2, '--confirm-no-live-writer', '--coordinator-thread-id', CRD));
  const offered = bytes();
  expect(ok(offer('--owner-thread-id', DRV, '--to-thread-id', D2, '--confirm-no-live-writer', '--coordinator-thread-id', CRD)).out.action).toBe('replay');
  hold(offer('--owner-thread-id', DRV, '--to-thread-id', D2, '--confirm-no-live-writer'), 'transfer-pending');
  hold(offer('--owner-thread-id', DRV, '--to-thread-id', 'driver-3', '--confirm-no-live-writer', '--coordinator-thread-id', CRD), 'transfer-pending');
  hold(x.sc('transfer', ...ID, '--transfer-key', 'k2', '--owner-thread-id', DRV, '--to-thread-id', D2, '--confirm-no-live-writer',
    '--coordinator-thread-id', CRD), 'transfer-pending');
  expect(bytes()).toBe(offered);
});

test('A3 accept needs the matching thread, key and claim checkout; success moves ownership and revokes author turns', () => {
  const { x, exp, author, turn, wc } = fence();
  const ID = ['--claim-id', 'c1', '--generation', '1'];
  const w = author('a1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  turn('k1', 't1', 'tk1', 'R1');
  ok(wc(w, 'k1', 't1', 'tk1', 'R1', 'feat/a1', x.base, 'src/a/x'));
  ok(x.sc('transfer', ...ID, '--owner-thread-id', DRV, '--to-thread-id', D2, '--transfer-key', 'x1', '--confirm-no-live-writer'));
  const acc = (...args) => x.sc('transfer', ...ID, '--accept', ...args);
  const bytes = () => readFileSync(`${x.S}/claims/c1.json`, 'utf8');
  const frozen = bytes();
  hold(acc('--thread-id', D2, '--transfer-key', 'x1'), '--checkout-path');
  hold(acc('--thread-id', D2, '--transfer-key', 'x1', '--checkout-path', x.slot('other')), 'checkout');
  hold(acc('--thread-id', D2, '--transfer-key', 'x9', '--checkout-path', x.dir), 'transfer-mismatch');
  hold(acc('--thread-id', 'driver-3', '--transfer-key', 'x1', '--checkout-path', x.dir), 'transfer-mismatch');
  expect(bytes()).toBe(frozen);
  const before = x.claim('c1');
  expect(ok(acc('--thread-id', D2, '--transfer-key', 'x1', '--checkout-path', `${x.dir}/.`)).out.action).toBe('accept');
  const after = x.claim('c1');
  expect(after).toMatchObject({ claimId: 'c1', generation: 1, state: before.state, ownerThreadId: D2,
    ownerHistory: [{ threadId: DRV, transferKey: 'x1' }] });
  expect('transfer' in after).toBe(false);
  expect(after.scopeRef.authorCheckouts[0].revokedBeforeTurn).toBe(1);
  // The old owner's runs never write again; the new owner authorizes a fresh turn.
  hold(wc(w, 'k1', 't1', 'tk1', 'R1', 'feat/a1', x.base, 'src/a/x'), 'actor');
  const wc2 = (tk, rid) => x.sc('check', ...ID, '--owner', D2, '--writer-checkout', w, '--expected-writer-checkout', w, '--attempt-key', 'k1',
    '--thread-id', 't1', '--turn-key', tk, '--run-id', rid, '--writer-branch', 'feat/a1', '--writer-head', x.base, '--paths', 'src/a/x');
  hold(wc2('tk1', 'R1'), 'revoked');
  const exp2 = (...args) => x.sc('expand', ...ID, '--owner-thread-id', D2, ...args);
  ok(exp2('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'tk2'));
  ok(exp2('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'tk2', '--run-id', 'R2'));
  ok(wc2('tk2', 'R2'));
  // Old owner holds actor everywhere.
  hold(exp('--branches', 'feat/z'), 'actor');
  hold(x.sc('check', ...ID, '--owner', DRV, '--checkout-path', x.dir), 'actor');
  hold(x.sc('release', ...ID, '--owner-thread-id', DRV, '--drop-branch', 'feat/a2'), 'actor');
  hold(x.sc('transfer', ...ID, '--owner-thread-id', DRV, '--to-thread-id', 'driver-3', '--transfer-key', 'x2', '--confirm-no-live-writer'), 'actor');
  ok(exp2('--branches', 'main'));
  ok(x.sc('check', ...ID, '--owner', D2, '--checkout-path', x.dir));
});

test('A3 accept replay checks the latest ownerHistory entry and the checkout path', () => {
  const { x, offer, accept, as, bytes } = a3();
  ok(offer('k1'));
  ok(accept('k1'));
  const done = bytes();
  expect(ok(accept('k1')).out.action).toBe('replay');
  hold(accept('k1', D2, x.slot('other')), 'checkout');
  hold(accept('k1', 'driver-3'), 'transfer-mismatch');
  expect(bytes()).toBe(done);
  // A second hop: replaying the first accept no longer matches the latest history entry.
  ok(x.sc('transfer', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', D2, '--to-thread-id', 'driver-3', '--transfer-key', 'k2',
    '--confirm-no-live-writer'));
  ok(accept('k2', 'driver-3'));
  hold(accept('k1'), 'transfer-mismatch');
  expect(x.claim('c1').ownerHistory).toEqual([{ threadId: DRV, transferKey: 'k1' }, { threadId: D2, transferKey: 'k2' }]);
  ok(as('driver-3').exp('--issues', '9'));
});

test('A3 offer -> cancel -> restart -> repeat offer -> delayed accept holds on cancelledTransfers and keeps the old owner', () => {
  const { x, offer, accept, cancel, exp, driverCheck, bytes } = a3();
  ok(offer('k1'));
  expect(ok(cancel('k1')).out.action).toBe('cancel');
  const c = x.claim('c1');
  expect('transfer' in c).toBe(false);
  expect(c.cancelledTransfers).toEqual([{ transferKey: 'k1', toThreadId: D2, coordinatorThreadId: null }]);
  const cancelled = bytes();
  expect(ok(cancel('k1')).out.action).toBe('replay');
  hold(cancel('k1', 'driver-9'), 'actor');
  // Restart: the old Driver repeats the same offer, then the successor's delayed accept arrives.
  hold(offer('k1'), 'cancelledTransfers');
  hold(accept('k1'), 'transfer-mismatch');
  expect(bytes()).toBe(cancelled);
  expect(x.claim('c1').ownerThreadId).toBe(DRV);
  ok(driverCheck());
  ok(exp('--issues', '7'));
  // A fresh key may transfer; the cancelled key's accept still holds.
  ok(offer('k2'));
  hold(accept('k1'), 'transfer-mismatch');
  ok(accept('k2'));
  expect(x.claim('c1').ownerThreadId).toBe(D2);
});

test('A3 a transfer key used by an accepted or cancelled transfer is never reused', () => {
  const { x, offer, accept, cancel } = a3();
  ok(offer('k1'));
  ok(accept('k1'));
  const back = (k) => x.sc('transfer', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', D2, '--to-thread-id', DRV,
    '--transfer-key', k, '--confirm-no-live-writer');
  hold(back('k1'), 'ownerHistory');
  ok(back('k2'));
  ok(x.sc('transfer', '--claim-id', 'c1', '--generation', '1', '--cancel', '--owner-thread-id', D2, '--transfer-key', 'k2'));
  hold(back('k2'), 'cancelledTransfers');
  hold(cancel('k1'), 'actor');
});

test('A3 owner cancel restores normal operation on a watching claim, which accept keeps watching', () => {
  const { x, offer, accept, cancel, rel, driverCheck } = a3(['--paths', 'src/a', '--prs', '41:feat/w', '--branches', 'main']);
  ok(rel('--to-watching', '--confirm-no-live-writer'));
  ok(offer('k1'));
  hold(driverCheck(), 'transfer-pending');
  ok(cancel('k1'));
  ok(driverCheck());
  ok(offer('k2'));
  ok(accept('k2'));
  expect(x.claim('c1')).toMatchObject({ state: 'watching', ownerThreadId: D2 });
  ok(driverCheck(D2));
});

test('A3 same-host Coordinator dual-crash cancel validates its receipt and the recorded Coordinator', () => {
  const x = coordClaim();
  const ID = ['--claim-id', 'c1', '--generation', '1'];
  const tr = (...args) => x.sc('transfer', ...ID, ...args);
  const receipt = (extra = {}) => JSON.stringify({ basis: 'non-acceptance', evidence: 'successor failed before accept', successorThreadId: D2,
    transferKey: 'k1', ambiguousSends: false, ...extra });
  const cc = (crd, r = receipt(), k = 'k1') => tr('--cancel', '--coordinator-thread-id', crd, '--transfer-key', k, '--transfer-non-accept-receipt', r);
  const bytes = () => readFileSync(`${x.S}/claims/c1.json`, 'utf8');
  ok(tr('--owner-thread-id', DRV, '--to-thread-id', D2, '--transfer-key', 'k1', '--confirm-no-live-writer'));
  const offered = bytes();
  hold(tr('--cancel', '--coordinator-thread-id', CRD, '--transfer-key', 'k1'), '--transfer-non-accept-receipt');
  for (const bad of [receipt({ basis: 'non-submission' }), receipt({ ambiguousSends: true }), receipt({ successorThreadId: 'driver-3' }),
    receipt({ transferKey: 'k9' }), receipt({ evidence: '' }), '{', '[]']) hold(cc(CRD, bad), 'receipt');
  hold(cc('coord-9'), 'actor');
  hold(cc(CRD, receipt({ transferKey: 'k9' }), 'k9'), 'transfer-mismatch');
  expect(bytes()).toBe(offered);
  expect(ok(cc(CRD)).out.action).toBe('cancel');
  expect(x.claim('c1')).toMatchObject({ ownerThreadId: DRV, cancelledTransfers: [{ transferKey: 'k1', toThreadId: D2, coordinatorThreadId: CRD }] });
  expect(ok(cc(CRD)).out.action).toBe('replay');
  hold(cc('coord-9'), 'actor');
  ok(x.sc('check', ...ID, '--owner', DRV, '--checkout-path', x.dir));
  ok(x.sc('expand', ...ID, '--owner-thread-id', DRV, '--issues', '7'));
});

test('A3 a post-rotation offer records the current Coordinator, which alone may cancel it', () => {
  const x = coordClaim();
  const ID = ['--claim-id', 'c1', '--generation', '1'];
  const tr = (...args) => x.sc('transfer', ...ID, ...args);
  const receipt = JSON.stringify({ basis: 'non-acceptance', evidence: 'e', successorThreadId: D2, transferKey: 'k1', ambiguousSends: false });
  ok(tr('--owner-thread-id', DRV, '--to-thread-id', D2, '--transfer-key', 'k1', '--confirm-no-live-writer', '--coordinator-thread-id', 'coord-2'));
  expect(x.claim('c1').transfer.coordinatorThreadId).toBe('coord-2');
  hold(tr('--cancel', '--coordinator-thread-id', CRD, '--transfer-key', 'k1', '--transfer-non-accept-receipt', receipt), 'actor');
  ok(tr('--cancel', '--coordinator-thread-id', 'coord-2', '--transfer-key', 'k1', '--transfer-non-accept-receipt', receipt));
  expect(x.claim('c1').cancelledTransfers).toEqual([{ transferKey: 'k1', toThreadId: D2, coordinatorThreadId: 'coord-2' }]);
  hold(tr('--cancel', '--coordinator-thread-id', CRD, '--transfer-key', 'k1', '--transfer-non-accept-receipt', receipt), 'actor');
  ok(x.sc('check', ...ID, '--owner', DRV, '--checkout-path', x.dir));
});

test('A3 mixed or empty transfer operands hold with byte-identical claims', () => {
  const { x, tr, offer, bytes } = a3();
  const frozen = bytes();
  const rcpt = JSON.stringify({ basis: 'non-acceptance', evidence: 'e', successorThreadId: D2, transferKey: 'k1', ambiguousSends: false });
  for (const args of [
    ['--accept', '--cancel', '--thread-id', D2, '--transfer-key', 'k1', '--checkout-path', x.dir],
    ['--accept', '--thread-id', D2, '--transfer-key', 'k1', '--checkout-path', x.dir, '--to-thread-id', D2],
    ['--accept', '--thread-id', D2, '--transfer-key', 'k1', '--checkout-path', x.dir, '--owner-thread-id', DRV],
    ['--accept', '--thread-id', D2, '--transfer-key', 'k1', '--checkout-path', x.dir, '--confirm-no-live-writer'],
    ['--cancel', '--owner-thread-id', DRV, '--coordinator-thread-id', CRD, '--transfer-key', 'k1'],
    ['--cancel', '--owner-thread-id', DRV, '--transfer-key', 'k1', '--transfer-non-accept-receipt', rcpt],
    ['--cancel', '--owner-thread-id', DRV, '--transfer-key', 'k1', '--to-thread-id', D2],
    ['--cancel', '--transfer-key', 'k1'],
    ['--owner-thread-id', DRV, '--to-thread-id', D2, '--transfer-key', 'k1', '--confirm-no-live-writer', '--thread-id', D2],
    ['--owner-thread-id', DRV, '--to-thread-id', D2, '--transfer-key', 'k1', '--confirm-no-live-writer', '--checkout-path', x.dir],
    ['--owner-thread-id', DRV, '--to-thread-id', D2, '--transfer-key', 'k1', '--confirm-no-live-writer', '--transfer-non-accept-receipt', rcpt],
    ['--owner-thread-id', DRV, '--to-thread-id', D2, '--confirm-no-live-writer'],
    ['--owner-thread-id', DRV, '--transfer-key', 'k1', '--confirm-no-live-writer'],
  ]) {
    hold(tr(...args));
    expect(bytes()).toBe(frozen);
  }
  ok(offer('k1'));
  const offered = bytes();
  hold(tr('--accept', '--cancel', '--thread-id', D2, '--transfer-key', 'k1', '--checkout-path', x.dir));
  hold(tr('--cancel', '--owner-thread-id', DRV, '--coordinator-thread-id', CRD, '--transfer-key', 'k1', '--transfer-non-accept-receipt', rcpt));
  expect(bytes()).toBe(offered);
});

test('A3 transfer fields stay off disk until used: offer writes transfer, cancel and accept leave only history', () => {
  const { x, offer, accept, cancel } = a3();
  expectRollbackShape(x.claim('c1'));
  ok(offer('k1'));
  expect(Object.keys(x.claim('c1')).filter((k) => NEW_CLAIM_KEYS.includes(k))).toEqual(['transfer']);
  ok(cancel('k1'));
  expect(Object.keys(x.claim('c1')).filter((k) => NEW_CLAIM_KEYS.includes(k))).toEqual(['cancelledTransfers']);
  ok(offer('k2'));
  ok(accept('k2'));
  expect(Object.keys(x.claim('c1')).filter((k) => NEW_CLAIM_KEYS.includes(k)).sort()).toEqual(['cancelledTransfers', 'ownerHistory']);
  expect(Object.keys(x.claim('c1').scopeRef).filter((k) => NEW_SCOPE_KEYS.includes(k))).toEqual([]);
});

test('A3 two concurrent accepts serialize under admission.lock: one wins, the other replays or holds busy', async () => {
  const { x, offer } = a3();
  ok(offer('k1'));
  const args = ['transfer', ...x.common(), '--claim-id', 'c1', '--generation', '1', '--accept', '--thread-id', D2, '--transfer-key', 'k1',
    '--checkout-path', x.dir];
  const spawn = () => Bun.spawn([process.execPath, '--no-env-file', helper, ...args], { cwd: tmp, env: { ...scrubbed, TMPDIR: tmp }, stdout: 'pipe' });
  const kids = [spawn(), spawn()];
  const outs = await Promise.all(kids.map(async (k) => ({ code: await k.exited, text: await new Response(k.stdout).text() })));
  const actions = outs.map((o) => (o.code === 0 ? JSON.parse(o.text).action : o.text.includes('busy') ? 'busy' : `bad:${o.code}:${o.text}`));
  expect(actions.filter((a) => a === 'accept')).toHaveLength(1);
  expect(actions.every((a) => ['accept', 'replay', 'busy'].includes(a)), actions.join()).toBe(true);
  expect(x.claim('c1')).toMatchObject({ ownerThreadId: D2, ownerHistory: [{ threadId: DRV, transferKey: 'k1' }] });
});

// ---- A3 r2: absolute accept checkout, acquire replay after settled history, pre-accept fence ----------
test('A3 r2 accept holds a relative --checkout-path on first acceptance and on replay, even from the claim checkout', () => {
  const { x, offer, accept, bytes } = a3();
  const fromCheckout = (...args) => {
    const r = Bun.spawnSync([process.execPath, '--no-env-file', helper, 'transfer', ...x.common(), '--claim-id', 'c1', '--generation', '1', ...args],
      { cwd: x.dir, env: { ...scrubbed, TMPDIR: tmp }, timeout: 30000 });
    return { code: r.exitCode, text: `${r.stdout}${r.stderr}` };
  };
  const rel = () => fromCheckout('--accept', '--thread-id', D2, '--transfer-key', 'k1', '--checkout-path', '.');
  ok(offer('k1'));
  const offered = bytes();
  hold(rel(), 'absolute');
  expect(bytes()).toBe(offered);
  ok(accept('k1', D2, `${x.dir}/.`));
  const done = bytes();
  hold(rel(), 'absolute');
  expect(ok(accept('k1', D2, `${x.dir}/.`)).out.action).toBe('replay');
  expect(bytes()).toBe(done);
});

test('A3 r2 an identical acquire replays after a cancelled transfer and holds transfer-pending while one is pending', () => {
  const { x, offer, cancel, bytes } = a3();
  const args = ['--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', 'src/b', 'docs', '--prs', '41:feat/w', '--branches', 'main'];
  expect(ok(x.acquire('c1', ...args)).out.action).toBe('replay');
  ok(offer('k1'));
  const offered = bytes();
  hold(x.acquire('c1', ...args), 'transfer-pending');
  expect(bytes()).toBe(offered);
  ok(cancel('k1'));
  const cancelled = bytes();
  expect(ok(x.acquire('c1', ...args)).out.action).toBe('replay');
  expect(bytes()).toBe(cancelled);
  expect(x.claim('c1').cancelledTransfers).toEqual([{ transferKey: 'k1', toThreadId: D2, coordinatorThreadId: null }]);
  hold(x.acquire('c1', ...args.slice(0, -1), 'feat/z'), 'different actor or scope');
});

test('A3 r2 release --pre-accept holds transfer-pending while a transfer is pending; --stale remains the only release exception', () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('c1', '--coordinator-thread-id', CRD, '--paths', 'src/a', '--base-commit', x.base));
  const c = x.claim('c1');
  c.transfer = { fromThreadId: DRV, toThreadId: D2, transferKey: 'k1', coordinatorThreadId: CRD };
  writeFileSync(`${x.S}/claims/c1.json`, `${JSON.stringify(c, null, 2)}\n`);
  const frozen = readFileSync(`${x.S}/claims/c1.json`, 'utf8');
  const receipt = JSON.stringify({ basis: 'non-submission', evidence: 'never sent', ambiguousSends: false });
  const pre = (crd) => x.sc('release', '--claim-id', 'c1', '--generation', '1', '--coordinator-thread-id', crd, '--pre-accept', '--pre-accept-receipt', receipt);
  hold(pre(CRD), 'transfer-pending');
  hold(pre('coord-9'), 'transfer-pending');
  expect(readFileSync(`${x.S}/claims/c1.json`, 'utf8')).toBe(frozen);
  expect(x.retired()).toEqual([]);
  ok(x.sc('release', '--stale', 'c1', '1', '--confirm-no-live-writer', '--confirm-no-retained-authors'));
});
