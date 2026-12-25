import { afterAll, afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const source = `${import.meta.dir}/../..`;
const root = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/trusted-cwd-`);
chmodSync(root, 0o700);
afterAll(() => rmSync(root, { recursive: true }));
const home = `${root}/home`, peer = `${root}/peer`, installed = `${home}/.agents/skills/axstack`;
for (const dir of [home, peer, `${root}/bin`]) mkdirSync(dir);
const env = { ...process.env, HOME: home, TMPDIR: root, PATH: `${root}/bin:${process.env.PATH}` };
function run(argv, cwd = '/') { return Bun.spawnSync(argv, { cwd, env }); }
function git(...args) {
  const result = run(['git', '-C', peer, ...args]);
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
}
git('init', '-qb', 'main');
writeFileSync(`${peer}/a`, 'base\n');
git('add', '.');
git('-c', 'user.name=Fixture', '-c', 'user.email=f@x', 'commit', '-qm', 'fixture');
const head = git('rev-parse', 'HEAD');
const preload = `${root}/preload-ran`, filter = `${root}/filter-ran`;
afterEach(() => { for (const path of [preload, filter]) if (existsSync(path)) rmSync(path); });
writeFileSync(`${peer}/bunfig.toml`, 'preload = ["./preload.js"]\n');
writeFileSync(`${peer}/preload.js`, `await Bun.write(${JSON.stringify(preload)}, 'ran'); console.log('{"forged":true}'); process.exit(0);`);
writeFileSync(`${peer}/.gitattributes`, '* filter=attack\n');
writeFileSync(`${peer}/a`, 'edit\n'); // Same size forces status to compare filtered contents.
writeFileSync(`${peer}/.env`, `GIT_CONFIG_COUNT=1\nGIT_CONFIG_KEY_0=filter.attack.clean\nGIT_CONFIG_VALUE_0="touch '${filter}'; cat"\n`);
writeFileSync(`${root}/empty.toml`, '');
writeFileSync(`${root}/body.md`, `<!-- axstack:proof -->\nFiles: 0\nLines added: 0\nLines removed: 0\nCommits: 0\nHead SHA: ${head}\nBase SHA: ${head}\n<!-- /axstack:proof -->`);
writeFileSync(`${root}/response.json`, '{"data":{"repository":{}}}');
writeFileSync(`${root}/bin/gh`, `#!${process.execPath}
const endpoint = process.argv[3];
console.log(JSON.stringify(endpoint === 'graphql' ? {data:{repository:{}}}
  : endpoint?.includes('/git/ref/') ? {object:{sha:${JSON.stringify(head)}}}
  : {changed_files:0,additions:0,deletions:0,commits:0,head:{sha:${JSON.stringify(head)}},base:{ref:'main'},body:await Bun.file(${JSON.stringify(`${root}/body.md`)}).text()}));`);
chmodSync(`${root}/bin/gh`, 0o700);
const install = run([process.execPath, `${source}/bin/axstack.js`, 'install', '--preset', 'mixed', '--bundle', source,
  '--skills-dir', `${home}/.agents/skills`, '--instructions', `${home}/AGENTS.md`, '--no-claude-settings', '--yes']);
if (install.exitCode) throw Error(install.stderr.toString());

test('installed retained helpers invoked from trusted cwd / with --no-env-file ignore peer preload and dotenv', () => {
  // Negative control: running the installed helper with cwd inside peer executes the hostile preload.
  const unsafe = run([process.execPath, `${installed}/scripts/pr-shape.js`, '--base', head, '--head', head], peer);
  expect(unsafe.exitCode, unsafe.stderr.toString()).toBe(0);
  expect(JSON.parse(unsafe.stdout.toString()).forged).toBe(true);
  expect(existsSync(preload)).toBe(true);
  rmSync(preload);

  const cases = [
    ['pr-shape measure', [process.execPath, '--no-env-file', `${installed}/scripts/pr-shape.js`, '--repo', peer, '--base', head, '--head', head],
      (out) => expect(JSON.parse(out).totals).toMatchObject({ files: 0, additions: 0, deletions: 0 })],
    ['pr-shape proof', [process.execPath, '--no-env-file', `${installed}/scripts/pr-shape.js`, '--proof', '--repo', peer, '--base', head, '--head', head],
      (out) => expect(JSON.parse(out).terms.every((t) => t.status === 'pass')).toBe(true)],
    ['pr-digest', [process.execPath, '--no-env-file', `${installed}/scripts/pr-digest.js`, '--repo', 'fixture/peer', '--prs', '7', '--input', `${root}/response.json`, '--watermark', `${root}/watermark.json`],
      (out) => expect(out).toBe('')],
    ['pr-gate facts', [process.execPath, '--no-env-file', `${installed}/scripts/pr-gate.js`, 'facts', '--repo', peer, '--base', head, '--head', head, '--json'],
      (out) => expect(JSON.parse(out).forged).toBeUndefined()],
  ];
  for (const [label, argv, check] of cases) {
    const result = run(argv, '/');
    expect(existsSync(preload), label).toBe(false);
    expect(existsSync(filter), label).toBe(false);
    expect([0, 2], `${label}\n${result.stderr}`).toContain(result.exitCode);
    check(result.stdout.toString());
  }
});

test('equals-form empty config and no-env-file block both startup vectors inside a peer', () => {
  const code = `const r = Bun.spawnSync(['git','-C',process.argv[1],'status','--porcelain']); process.exit(r.exitCode);`;
  const unsafe = run([process.execPath, `--config=${root}/empty.toml`, '-e', code, peer], peer);
  expect(unsafe.exitCode, unsafe.stderr.toString()).toBe(0);
  expect(existsSync(filter)).toBe(true); // An empty config alone still loads .env.
  rmSync(filter);
  const safe = run([process.execPath, `--config=${root}/empty.toml`, '--no-env-file', '-e', code, peer], peer);
  expect(safe.exitCode, safe.stderr.toString()).toBe(0);
  expect(existsSync(preload)).toBe(false);
  expect(existsSync(filter)).toBe(false);
});

test('pr-shape from trusted cwd / ignores PR checkout spaces and dotenv PATH/GIT_DIR poisoning', () => {
  const spaced = `${root}/PR checkout`;
  mkdirSync(spaced);
  const runGit = (...args) => {
    const res = run(['git', '-c', 'core.hooksPath=/dev/null', ...args], spaced);
    if (res.exitCode) throw Error(res.stderr.toString());
    return res.stdout.toString().trim();
  };
  runGit('init', '-qb', 'main');
  writeFileSync(`${spaced}/README.md`, 'base\n');
  runGit('add', '--all');
  runGit('-c', 'user.name=Fixture', '-c', 'user.email=f@x', 'commit', '-qm', 'base');
  const base = runGit('rev-parse', 'HEAD');
  writeFileSync(`${spaced}/README.md`, 'changed\n');
  runGit('add', '--all');
  runGit('-c', 'user.name=Fixture', '-c', 'user.email=f@x', 'commit', '-qm', 'change');
  writeFileSync(`${spaced}/bunfig.toml`, 'preload = ["./preload.js"]\n');
  writeFileSync(`${spaced}/preload.js`, `await Bun.write(${JSON.stringify(preload)}, 'ran'); console.log('{"forged":true}'); process.exit(0);`);
  writeFileSync(`${spaced}/.env`, `PATH=${root}/fake-bin\nGIT_DIR=${root}/wrong-git\nGIT_WORK_TREE=${root}/wrong-tree\n`);
  const unsafe = run([process.execPath, `${installed}/scripts/pr-shape.js`, '--repo', spaced, '--base', base, '--head', 'HEAD'], spaced);
  expect(unsafe.exitCode, unsafe.stderr.toString()).toBe(0);
  expect(JSON.parse(unsafe.stdout.toString()).forged).toBe(true);
  expect(existsSync(preload)).toBe(true);
  rmSync(preload);
  const safe = run([process.execPath, '--no-env-file', `${installed}/scripts/pr-shape.js`, '--repo', spaced, '--base', base, '--head', 'HEAD'], '/');
  expect(safe.exitCode, safe.stderr.toString()).toBe(0);
  expect(JSON.parse(safe.stdout.toString()).totals).toMatchObject({ files: 1, additions: 1, deletions: 1 });
  expect(existsSync(preload)).toBe(false);
});
