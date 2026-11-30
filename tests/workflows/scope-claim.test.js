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
    ra['github.com/acme/widget'].pendingReplace = { environmentId: 'env-1', canonicalCommonDir: crash === 'mismatch' ? c1.C + '-x' : c2.C };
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
