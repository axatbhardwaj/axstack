import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { verifyFrontend } from '../../src/voa-release.js';
import { makeTempRoot, runCli } from './helpers.js';

const cli = join(import.meta.dir, '../../bin/axstack.js');
const run = (args, expectFail = false) =>
  runCli(cli, ['voa', ...args], { expectFail, env: { HOME: makeTempRoot('voa-home-') } }).out;

// find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
const fixtureDigest = '55cb572e59eaedadd0d36ea5af6512a7a87d85357ab9ee2b4fa4b28a12e7fde9';
function fixture() {
  const root = makeTempRoot('voa-release-');
  const frontend = join(root, 'dist');
  mkdirSync(join(frontend, 'a'), { recursive: true });
  writeFileSync(join(frontend, 'index.html'), 'html');
  writeFileSync(join(frontend, '.hidden'), 'dot');
  writeFileSync(join(frontend, 'a/file name'), 'inner');
  writeFileSync(join(frontend, 'a-'), 'dash');
  writeFileSync(join(frontend, '\uE000'), 'bmp');
  writeFileSync(join(frontend, '\u{10000}'), 'nonbmp');
  return frontend;
}

test('release prints exactly the public companion pins', () => {
  expect(JSON.parse(run(['release', '--json']))).toEqual({
    version: 1,
    desktopVersion: '0.1.16',
    revision: '8b1a6d597f0d5672faa614149f13d587ba643a49',
    sha256: '111e909540f6d3f819e9bd853371f02bf9a2ecd63dc20cdfc66ffc5bd1ec5be9',
  });
});

test('release, verify and install require explicit options and never accept a digest override', () => {
  const frontend = fixture();
  for (const command of ['release', 'verify', 'install']) {
    expect(run([command, '--help'])).toContain(`axstack voa ${command} `);
    expect(run([command], true)).toContain('Missing');
  }
  for (const args of [
    ['release', '--json', '--json'],
    ['verify', '--frontend', 'relative'],
    ['verify', '--frontend', frontend, '--sha256', fixtureDigest],
    ['verify', '--frontend', frontend, '--frontend', frontend],
    ['verify', '--help', '--extra'],
    ['install', '--frontend', frontend, '--settings', 'relative'],
    ['install', '--frontend', frontend, '--settings'],
    ['install', '--frontend', frontend, '--settings', '/settings', '--json'],
  ]) expect(run(args, true)).toMatch(/absolute|Unknown/);
});

test('a different build fails verification and install leaves settings and receipt alone', () => {
  const frontend = fixture();
  const settings = join(frontend, '../settings.json');
  const initial = '{"theme":"light"}';
  writeFileSync(settings, initial);
  expect(run(['verify', '--frontend', frontend], true)).toContain('digest mismatch');
  expect(run(['install', '--settings', settings, '--frontend', frontend], true)).toContain('digest mismatch');
  expect(readFileSync(settings, 'utf8')).toBe(initial);
  expect(existsSync(settings + '.voa.json')).toBe(false);
});

test('verify rejects missing, aliased or ambiguous input paths', () => {
  const frontend = fixture();
  const alias = frontend + '-alias';
  symlinkSync(frontend, alias);
  for (const path of [frontend + '-missing', frontend + '/.', frontend + '/../dist', alias, alias + '/']) {
    expect(run(['verify', '--frontend', path], true)).toContain('frontend directory');
  }
});

test('verify rejects links and names that would require GNU checksum escaping', () => {
  for (const name of ['bad\nname', 'bad\rname', 'bad\\name']) {
    const frontend = fixture();
    writeFileSync(join(frontend, name), 'extra');
    expect(run(['verify', '--frontend', frontend], true)).toContain('filename');
  }
  const frontend = fixture();
  symlinkSync('index.html', join(frontend, 'alias'));
  expect(run(['verify', '--frontend', frontend], true)).toContain('regular files');
});

test('GNU byte order covers hidden files, nested paths and UTF-8 beyond the BMP', () => {
  const frontend = fixture();
  verifyFrontend(frontend, fixtureDigest);
  const hidden = join(frontend, '.hidden');
  writeFileSync(hidden, 'new');
  expect(() => verifyFrontend(frontend, fixtureDigest)).toThrow('digest mismatch');
  unlinkSync(hidden);
  expect(() => verifyFrontend(frontend, fixtureDigest)).toThrow('digest mismatch');
  writeFileSync(hidden, 'dot');
  writeFileSync(join(frontend, 'a/extra'), '');
  expect(() => verifyFrontend(frontend, fixtureDigest)).toThrow('digest mismatch');
});

test('reject an oversized sparse file before hashing its contents', () => {
  const frontend = fixture();
  truncateSync(join(frontend, 'index.html'), 1024 ** 3);
  expect(() => verifyFrontend(frontend, fixtureDigest)).toThrow('limit');
});
