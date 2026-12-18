import { describe, expect, mock, test } from 'bun:test';
import * as fs from 'node:fs';
import { chmodSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import * as strict from '../../skills/axstack/scripts/lib/strict-input.js';
import { makeTempDir } from '../temp-dir.js';
import { applyLookalike, LOOKALIKES } from './fixtures/strict-input-lookalikes.js';

const { decodeUtf8, readStrictJson, ticketId, repoSlug, branchName, githubPrUrl, printable } = strict;
const modulePath = `${import.meta.dir}/../../skills/axstack/scripts/lib/strict-input.js`;
const root = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/strict-input-`);
chmodSync(root, 0o700);
const REASONS = ['bad-path', 'bad-limit', 'missing', 'not-regular', 'unreadable', 'too-large', 'bom', 'utf8', 'json'];
const enc = (s) => new TextEncoder().encode(s);
let fileCount = 0;
function file(bytes) {
  const path = `${root}/f${fileCount++}.json`;
  writeFileSync(path, bytes);
  return path;
}

// Valid bases per grammar, with the value each returns.
const GRAMMARS = {
  ticketId: { check: ticketId, valid: ['ABC-123', 'abc-123', 'a.b', 'Accounts', 'alias-paths', 'none1', 'Unknowns'] },
  repoSlug: {
    check: repoSlug,
    valid: ['octo/repo', 'Accounts/alias-paths', 'a-b/c_d-e', 'octo/.github', 'octo/_private', 'octo/-dash'],
  },
  branchName: { check: branchName, valid: ['feat/waits-strict-input', 'alias-paths', 'a.b', 'release/v1.2', 'A'] },
  githubPrUrl: {
    check: githubPrUrl,
    valid: ['https://github.com/octo/repo/pull/7', 'https://github.com/Accounts/alias-paths/pull/999999999999999'],
  },
};
const accepted = (name, s) => {
  if (name === 'repoSlug') return { owner: s.split('/')[0], name: s.split('/')[1] };
  if (name === 'githubPrUrl') {
    const [, , , owner, repo, , pr] = s.split('/');
    return { repo: { owner, name: repo }, pr };
  }
  return s;
};

const BAD_UTF8 = [
  [0xff],
  [0x80],
  [0xc3],
  [0xc0, 0xaf],
  [0xed, 0xa0, 0x80],
  [0xf4, 0x90, 0x80, 0x80],
  [0xf8, 0x88, 0x80, 0x80, 0x80],
];
const VALID_JSON = enc('{"id":"a\u00e9"}');
function malformedVariants() {
  const out = [];
  for (let i = 0; i <= VALID_JSON.length; i++) {
    for (const bad of BAD_UTF8) out.push(Uint8Array.from([...VALID_JSON.slice(0, i), ...bad, ...VALID_JSON.slice(i)]));
    if (i < VALID_JSON.length) out.push(Uint8Array.from(VALID_JSON, (b, j) => (j === i ? 0xff : b)));
  }
  return out;
}

describe('malformed UTF-8 is unknown with a fixed reason', () => {
  test('decodeUtf8 returns null for malformed bytes at every position, a BOM or non-bytes', () => {
    const accepted = malformedVariants().filter((bytes) => decodeUtf8(bytes) !== null);
    expect(accepted).toEqual([]);
    expect(decodeUtf8(Uint8Array.from([0xef, 0xbb, 0xbf, ...VALID_JSON]))).toBeNull();
    for (const notBytes of ['{}', null, undefined, [123, 125], VALID_JSON.buffer])
      expect(decodeUtf8(notBytes)).toBeNull();
  });

  test('decodeUtf8 returns valid UTF-8 exactly, including a non-leading U+FEFF', () => {
    expect(decodeUtf8(VALID_JSON)).toBe('{"id":"a\u00e9"}');
    expect(decodeUtf8(enc('a\ufeff\u{1d41a}'))).toBe('a\ufeff\u{1d41a}');
    expect(decodeUtf8(new Uint8Array())).toBe('');
  });

  test('readStrictJson gives the utf8 reason for malformed bytes at every position and never input text', () => {
    const results = malformedVariants().map((bytes) => readStrictJson(file(bytes), { maxBytes: 64 }));
    expect(results.filter((r) => JSON.stringify(r) !== '{"reason":"utf8"}')).toEqual([]);
  });

  test('readStrictJson rejects a BOM, bad JSON, size, kind and arguments with fixed codes', () => {
    const ok = file(VALID_JSON);
    const link = `${root}/link.json`;
    symlinkSync(ok, link);
    const dir = `${root}/dir.json`;
    mkdirSync(dir);
    const fifo = `${root}/fifo.json`;
    expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
    const locked = file(VALID_JSON);
    chmodSync(locked, 0o000);
    const cases = [
      [file(Uint8Array.from([0xef, 0xbb, 0xbf, ...VALID_JSON])), { maxBytes: 64 }, 'bom'],
      [file(Uint8Array.from([...VALID_JSON, 0xff])), { maxBytes: 64 }, 'utf8'],
      [file(enc('{"none":')), { maxBytes: 64 }, 'json'],
      [file(enc('')), { maxBytes: 64 }, 'json'],
      [ok, { maxBytes: VALID_JSON.length - 1 }, 'too-large'],
      [file(Uint8Array.from([...VALID_JSON, 0xff])), { maxBytes: VALID_JSON.length }, 'too-large'],
      [link, { maxBytes: 64 }, 'not-regular'],
      [dir, { maxBytes: 64 }, 'not-regular'],
      [fifo, { maxBytes: 64 }, 'not-regular'],
      [locked, { maxBytes: 64 }, 'unreadable'],
      [`${root}/absent.json`, { maxBytes: 64 }, 'missing'],
      ['', { maxBytes: 64 }, 'bad-path'],
      [`${root}/a\u0000.json`, { maxBytes: 64 }, 'bad-path'],
      [42, { maxBytes: 64 }, 'bad-path'],
      [ok, undefined, 'bad-limit'],
      [ok, { maxBytes: 0 }, 'bad-limit'],
      [ok, { maxBytes: 1.5 }, 'bad-limit'],
      [ok, { maxBytes: '64' }, 'bad-limit'],
    ];
    expect(cases.map(([path, options]) => readStrictJson(path, options))).toEqual(
      cases.map(([, , reason]) => ({ reason })),
    );
    expect([...new Set(cases.map(([, , reason]) => reason))].sort()).toEqual([...REASONS].sort());
    expect(strict.STRICT_JSON_REASONS).toEqual(REASONS);
  });

  test('readStrictJson returns the parsed value of a strict file within maxBytes', () => {
    expect(readStrictJson(file(VALID_JSON), { maxBytes: VALID_JSON.length })).toEqual({ value: { id: 'a\u00e9' } });
    expect(readStrictJson(file(enc('[1,"\u200b"]')), { maxBytes: 64 })).toEqual({ value: [1, '\u200b'] });
  });
});

describe('readStrictJson refuses a path swapped between lstat and open', () => {
  // A one-shot hook runs right after the module's lstat so the swap lands before its open.
  const realFs = { ...fs };
  let afterLstat = null;
  mock.module('node:fs', () => ({
    ...realFs,
    lstatSync: (...args) => {
      const stat = realFs.lstatSync(...args);
      const hook = afterLstat;
      afterLstat = null;
      hook?.(args[0]);
      return stat;
    },
  }));
  const swapIn = (make) => (path) => {
    make(`${path}.swap`);
    renameSync(`${path}.swap`, path);
  };
  const other = file(enc('{"id":"b\u00e9"}'));
  const swaps = [
    ['a symlink to a valid file', swapIn((p) => symlinkSync(other, p))],
    ['a FIFO', swapIn((p) => expect(Bun.spawnSync(['mkfifo', p]).exitCode).toBe(0))],
    ['another regular file', swapIn((p) => writeFileSync(p, VALID_JSON))],
  ];

  test.each(swaps)('after lstat, %s is not-regular', (_, swap) => {
    let swapped = 0;
    afterLstat = (path) => {
      swap(path);
      swapped++;
    };
    expect(readStrictJson(file(VALID_JSON), { maxBytes: 64 })).toEqual({ reason: 'not-regular' });
    expect(swapped).toBe(1);
  });

  test('without a swap the hooked read returns the value', () => {
    let calls = 0;
    afterLstat = () => calls++;
    expect(readStrictJson(file(VALID_JSON), { maxBytes: 64 })).toEqual({ value: { id: 'a\u00e9' } });
    expect(calls).toBe(1);
  });
});

describe('grammars accept exact values and reject look-alikes', () => {
  test('every LOOKALIKES vector applied to a valid value of each grammar returns null', () => {
    const leaks = [];
    for (const [name, { check, valid }] of Object.entries(GRAMMARS)) {
      for (const base of valid) {
        for (const vector of LOOKALIKES) {
          const input = applyLookalike(vector, base);
          if (check(input) !== null) leaks.push(`${name} ${vector.name} ${JSON.stringify(input)}`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  test('look-alike strings inserted at every position of each valid value return null', () => {
    const leaks = [];
    for (const [name, { check, valid }] of Object.entries(GRAMMARS)) {
      for (const base of valid) {
        for (const vector of LOOKALIKES) {
          const text = vector.suffix ?? vector.prefix ?? vector.replace;
          for (let i = 0; i <= base.length; i++) {
            const inputs = [base.slice(0, i) + text + base.slice(i)];
            if (i < base.length) inputs.push(base.slice(0, i) + text + base.slice(i + 1));
            for (const input of inputs) if (check(input) !== null) leaks.push(`${name} ${vector.name} at ${i}`);
          }
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  test('valid values pass unchanged and case-distinct ids stay distinct', () => {
    for (const [name, { check, valid }] of Object.entries(GRAMMARS)) {
      for (const s of valid) expect(check(s)).toEqual(accepted(name, s));
    }
    expect(ticketId('ABC-123')).toBe('ABC-123');
    expect(ticketId('abc-123')).toBe('abc-123');
    expect(branchName('Feat/X')).toBe('Feat/X');
    expect(branchName('feat/x')).toBe('feat/x');
    expect(repoSlug('Octo/Repo')).toEqual({ owner: 'Octo', name: 'Repo' });
  });

  test('an exhaustive BMP code unit inside each valid value is accepted only from the ASCII grammar set', () => {
    const shapes = [
      ['ticketId', ticketId, (c) => `A${c}`, /^[A-Za-z0-9.-]$/],
      ['repoSlug', repoSlug, (c) => `o/n${c}x`, /^[A-Za-z0-9._-]$/],
      ['branchName', branchName, (c) => `a${c}b`, /^[A-Za-z0-9._/-]$/],
      ['githubPrUrl', githubPrUrl, (c) => `https://github.com/o${c}x/r/pull/1`, /^[A-Za-z0-9-]$/],
    ];
    const wrong = [];
    for (let u = 0; u <= 0xffff; u++) {
      const c = String.fromCharCode(u);
      for (const [name, check, shape, allowed] of shapes) {
        const input = shape(c);
        const expected = allowed.test(c) ? accepted(name, input) : null;
        if (!Bun.deepEquals(check(input), expected)) wrong.push(`${name} U+${u.toString(16)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test('no grammar trims, case-folds or accepts non-strings', () => {
    for (const { check, valid } of Object.values(GRAMMARS)) {
      for (const s of valid)
        for (const padded of [` ${s}`, `${s} `, `${s}\n`, `\t${s}`]) expect(check(padded)).toBeNull();
      for (const other of [null, undefined, 7, ['a'], { toString: () => valid[0] }, new String(valid[0])]) {
        expect(check(other)).toBeNull();
      }
    }
  });

  test('ticketId follows its grammar and rejects none and unknown in any case', () => {
    for (const s of ['none', 'NONE', 'None', 'nOnE', 'unknown', 'UNKNOWN', 'Unknown', 'unKnoWn'])
      expect(ticketId(s)).toBeNull();
    for (const s of ['', '.a', '-a', '_a', 'a_b', 'a/b', 'a b', 'A'.repeat(65)]) expect(ticketId(s)).toBeNull();
    expect(ticketId('A'.repeat(64))).toBe('A'.repeat(64));
  });

  test('repoSlug follows its grammar', () => {
    const bad = [
      'a',
      'a/',
      '/a',
      'a/b/c',
      './a',
      'a/.',
      '../a',
      'a/..',
      '-a/b',
      'a//b',
      `${'o'.repeat(101)}/n`,
      `o/${'n'.repeat(101)}`,
    ];
    for (const s of bad) expect(repoSlug(s)).toBeNull();
    expect(repoSlug(`${'o'.repeat(39)}/${'n'.repeat(100)}`)).toEqual({
      owner: 'o'.repeat(39),
      name: 'n'.repeat(100),
    });
  });

  test('repoSlug follows GitHub owner and repository name rules', () => {
    for (const [owner, name] of [
      ['octo', '.github'],
      ['octo', '_private'],
      ['octo', '-dash'],
      ['a', 'b'],
      ['a-b-c', 'x'],
    ]) {
      expect(repoSlug(`${owner}/${name}`)).toEqual({ owner, name });
    }
    const bad = [
      '-octo/x',
      'octo-/x',
      'oc--to/x',
      '_octo/x',
      'oc.to/x',
      'oc_to/x',
      'octo/.',
      'octo/..',
      'octo/',
      `${'o'.repeat(40)}/x`,
      `octo/${'n'.repeat(101)}`,
    ];
    expect(bad.filter((s) => repoSlug(s) !== null)).toEqual([]);
    expect(githubPrUrl('https://github.com/octo/.github/pull/3')).toEqual({
      repo: { owner: 'octo', name: '.github' },
      pr: '3',
    });
    expect(githubPrUrl('https://github.com/oc.to/repo/pull/3')).toBeNull();
  });

  test('branchName follows its grammar', () => {
    const bad = [
      '',
      'a..b',
      'a//b',
      '/a',
      'a/',
      '.a',
      'a.',
      'a.lock',
      'feat/x.lock',
      'a@{1}',
      'a b',
      'a~1',
      'a^',
      'a:b',
      'a?b',
      'a*b',
      'a[b',
      'a\\b',
      '-a',
      '_a',
      'a'.repeat(201),
    ];
    for (const s of bad) expect(branchName(s)).toBeNull();
    expect(branchName('a'.repeat(200))).toBe('a'.repeat(200));
    expect(branchName('a.locks')).toBe('a.locks');
  });

  test('branchName rejects path segments that start with a dot or end with .lock', () => {
    for (const s of ['a/.b', 'a.lock/b', '.a', 'feat/.hidden/x', 'a/b.lock/c', 'a/.lock', 'a/b/.c']) {
      expect(branchName(s)).toBeNull();
    }
    for (const s of ['a/b.c', 'a.b/c', 'a/lock/b', 'a/b.locks/c', 'lock/a', 'a/b-.c']) expect(branchName(s)).toBe(s);
  });

  test('every accepted branchName is a valid git ref name', () => {
    const candidates = new Set([
      'a.lock/b',
      'a/b.lock',
      'a/b.lock/c',
      'lock/a',
      'a/lock',
      'a.locka',
      'a/.lock',
      'a/-b',
    ]);
    let level = [''];
    for (let length = 1; length <= 5; length++) {
      level = level.flatMap((prefix) => ['a', '.', '/', '-'].map((c) => prefix + c));
      for (const s of level) candidates.add(s);
    }
    const accepted = [...candidates].filter((s) => branchName(s) !== null);
    const refused = accepted.filter(
      (s) => Bun.spawnSync(['git', 'check-ref-format', `refs/heads/${s}`]).exitCode !== 0,
    );
    expect(refused).toEqual([]);
    expect(accepted.length).toBeGreaterThan(100);
  });
});

describe('githubPrUrl accepts only the exact canonical form', () => {
  test('rejects query, fragment, port, userinfo, percent-escape, trailing slash, other hosts and bad numbers', () => {
    const p = '/octo/repo/pull/1';
    const bad = [
      `https://github.com${p}?x=1`,
      `https://github.com${p}?`,
      `https://github.com${p}#x`,
      `https://github.com${p}#`,
      `https://github.com:443${p}`,
      `https://github.com:${p}`,
      `https://user@github.com${p}`,
      `https://u:p@github.com${p}`,
      'https://github.com/oct%6f/repo/pull/1',
      'https://github.com/octo/repo/pull/%31',
      'https://github.com/octo/repo%2Fpull/1',
      `https://github.com${p}/`,
      `https://github.com${p}/files`,
      `https://github.com${p}.diff`,
      `https://www.github.com${p}`,
      `https://github.com.evil.example${p}`,
      `https://gist.github.com${p}`,
      `https://github.com.${p}`,
      `https://api.github.com/repos${p}`,
      `http://github.com${p}`,
      `HTTPS://github.com${p}`,
      `https://GitHub.com${p}`,
      `https://GITHUB.COM${p}`,
      `//github.com${p}`,
      `github.com${p}`,
      `https:\\\\github.com${p}`,
      `https:/github.com${p}`,
      'https://github.com/octo/repo/pulls/1',
      'https://github.com/octo/repo/issues/1',
      'https://github.com/octo/repo/Pull/1',
      'https://github.com/octo/pull/1',
      'https://github.com/../repo/pull/1',
      'https://github.com/octo/./pull/1',
      'https://github.com/octo/repo/pull/0',
      'https://github.com/octo/repo/pull/01',
      'https://github.com/octo/repo/pull/',
      'https://github.com/octo/repo/pull/1234567890123456',
      'https://github.com/octo/repo/pull/9007199254740993',
      'https://github.com/octo/repo/pull/1.0',
      'https://github.com/octo/repo/pull/+1',
      'https://github.com/octo/repo/pull/1e3',
      'https://github.com/octo/repo/pull/0x1',
      'https://github.com/octo/repo/pull/-1',
      `https://github.com${p} `,
    ];
    expect(bad.filter((s) => githubPrUrl(s) !== null)).toEqual([]);
  });

  test('returns the repo and the PR digits as a string', () => {
    expect(githubPrUrl('https://github.com/octo/repo/pull/42')).toEqual({
      repo: { owner: 'octo', name: 'repo' },
      pr: '42',
    });
    const max = githubPrUrl('https://github.com/a-b/c_d/pull/999999999999999');
    expect(max).toEqual({ repo: { owner: 'a-b', name: 'c_d' }, pr: '999999999999999' });
    expect(typeof max.pr).toBe('string');
  });
});

const ESCAPED = /^(?:[\x21-\x5b\x5d-\x7e]|\\u[0-9a-f]{4})*$/;
const unescapeUnits = (s) => s.replace(/\\u([0-9a-f]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));

describe('printable escapes everything outside 0x21-0x7E', () => {
  test('escapes the backslash, space, controls, non-ASCII and lone surrogates as lowercase \\uXXXX', () => {
    expect(printable('none')).toBe('none');
    expect(printable('a\\b')).toBe('a\\u005cb');
    expect(printable('\\u006eone')).toBe('\\u005cu006eone');
    expect(printable('a b\n')).toBe('a\\u0020b\\u000a');
    expect(printable('\u200bnone')).toBe('\\u200bnone');
    expect(printable('\ud800x\u{1d41a}')).toBe('\\ud800x\\ud835\\udc1a');
    expect(printable('')).toBe('');
    for (const other of [null, undefined, 7, { toString: () => 'none' }]) expect(printable(other)).toBeNull();
  });

  test('an exhaustive BMP sweep around none and unknown prints only escaped ASCII and never the bare word', () => {
    const wrong = [];
    for (let u = 0; u <= 0xffff; u++) {
      const c = String.fromCharCode(u);
      for (const s of [`none${c}`, `${c}none`, `unknown${c}`, `${c}unknown`]) {
        const out = printable(s);
        if (!ESCAPED.test(out) || unescapeUnits(out) !== s || out === 'none' || out === 'unknown') wrong.push(u);
      }
    }
    expect(wrong).toEqual([]);
  });

  test('look-alikes of none and unknown never print as the bare word', () => {
    for (const word of ['none', 'unknown']) {
      for (const vector of LOOKALIKES) {
        const out = printable(applyLookalike(vector, word));
        expect(ESCAPED.test(out)).toBe(true);
        expect(out).not.toBe(word);
      }
    }
  });
});

const READ_ONLY_FS = new Set(['closeSync', 'constants', 'fstatSync', 'lstatSync', 'openSync', 'readSync']);
function moduleViolations(text) {
  // Whole-line comments document the interface, so only code lines are checked.
  const source = text.replace(/^\s*\/\/.*$/gm, '');
  const found = [];
  for (const [, names, from] of source.matchAll(/\bimport\s*([^'"]*?)\s*(?:from\s*)?['"]([^'"]+)['"]/g)) {
    if (from !== 'node:fs') found.push(`import ${from}`);
    for (const name of names
      .replace(/[{}]/g, ' ')
      .split(/[\s,]+/)
      .filter(Boolean)) {
      if (from === 'node:fs' && !READ_ONLY_FS.has(name)) found.push(`node:fs ${name}`);
    }
  }
  const banned =
    /\bimport\s*\(|\brequire\s*\(|\bwrite|\bappend|\bfetch\b|process\.env|\bBun\b|XMLHttpRequest|WebSocket|\beval\b|\bFunction\s*\(/g;
  for (const [match] of source.matchAll(banned)) found.push(match);
  return found;
}

test('the module imports only read-only node:fs and performs no writes or network calls', () => {
  expect(moduleViolations("import { writeFileSync } from 'node:fs';\nimport net from './net.js';\nfetch(x);")).toEqual([
    'node:fs writeFileSync',
    'import ./net.js',
    'write',
    'fetch',
  ]);
  const source = readFileSync(modulePath, 'utf8');
  expect(moduleViolations(source)).toEqual([]);
  // readStrictJson reads its file through exactly one node:fs import.
  expect(source.replace(/^\s*\/\/.*$/gm, '').match(/\bimport\b[^;]*;/g)).toHaveLength(1);
});
