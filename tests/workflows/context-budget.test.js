import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const cli = `${import.meta.dir}/../../skills/axstack/scripts/context-budget.js`;
const root = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/budget-`);

function check(unit, texts, limit) {
  const paths = texts.map((text, index) => {
    const file = `${root}/${index}.md`;
    writeFileSync(file, text);
    return file;
  });
  const result = Bun.spawnSync([process.execPath, cli, unit, ...paths], {
    env: limit === undefined ? {} : { AXSTACK_CONTEXT_TOKEN_LIMIT: limit },
  });
  return [result.exitCode, JSON.parse(result.stdout.toString())];
}

for (const [unit, limit] of Object.entries({
  global: 6000,
  project: 1500,
  owner: 1000,
  handoff: 750,
  tenet: 500,
  playbook: 1500,
})) {
  test(`${unit} fits exactly and holds one over across files`, () => {
    const prefix = ' a'.repeat(limit - 1);
    expect(check(unit, [prefix, ' a'])).toEqual([0, { unit, count: limit, limit }]);
    expect(check(unit, [prefix, ' a a'], '99999')).toEqual([2, { unit, count: limit + 1, limit }]);
  });
}

test('o200k_base ordinary Markdown and multilingual text with CRLF and literal special tokens', () => {
  const texts = ['## नमस्ते 🌍\n\n**東京** café\r\nمرحبا!', 'foo<|endoftext|>bar', '😀😀😀😀'];
  expect(check('owner', texts, '27')).toEqual([2, { unit: 'owner', count: 28, limit: 27 }]);
});

test('missing input, invalid UTF-8 and malformed provider limits cannot pass', () => {
  for (const [texts, limit] of [
    [[], undefined],
    [[Uint8Array.of(255)], undefined],
    [['tiny'], '0'],
  ]) {
    expect(check('project', texts, limit)[0]).toBe(2);
  }
});

test('bounds memory before processing oversized files', () => {
  const [code, result] = check('global', [' '.repeat(1024 * 1024 + 1)]);
  expect(code).toBe(2);
  expect(result).toMatchObject({ unit: 'global', count: null, limit: 6000 });
});
