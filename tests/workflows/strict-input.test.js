import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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
  repoSlug: { check: repoSlug, valid: ['octo/repo', 'Accounts/alias-paths', 'a.b/c_d-e'] },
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
      ['githubPrUrl', githubPrUrl, (c) => `https://github.com/o${c}x/r/pull/1`, /^[A-Za-z0-9._-]$/],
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
      'a/_b',
      'a//b',
      `${'o'.repeat(101)}/n`,
      `o/${'n'.repeat(101)}`,
    ];
    for (const s of bad) expect(repoSlug(s)).toBeNull();
    expect(repoSlug(`${'o'.repeat(100)}/${'n'.repeat(100)}`)).toEqual({
      owner: 'o'.repeat(100),
      name: 'n'.repeat(100),
    });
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
});

