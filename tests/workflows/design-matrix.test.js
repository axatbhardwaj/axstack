import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const script = `${import.meta.dir}/../../skills/axstack/scripts/design-matrix.js`;
const fixtures = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/design-matrix-`);
afterAll(() => rmSync(fixtures, { recursive: true }));

const raw = (json) => ['```axstack-matrix', json, '```', ''].join('\n');
const fence = (matrix) => raw(JSON.stringify(matrix));

function diagonal() {
  return {
    version: 1,
    split: 'report',
    parent: null,
    claim: 'uncoupled',
    columns: ['accumulate', 'format'],
    rows: [
      { fr: 'total', dp: 'accumulate', cells: { accumulate: 'X', format: '0' } },
      { fr: 'precision', dp: 'format', cells: { accumulate: '0', format: 'X' } },
    ],
    evidence: 'Keep the original decimal and round its representation only.',
  };
}

function invoke(args) {
  const result = Bun.spawnSync([process.execPath, script, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function check(document) {
  const path = `${fixtures}/candidate.md`;
  writeFileSync(path, document);
  const result = invoke(['--input', path]);
  expect(result.stderr).toBe('');
  return { ...result, ...JSON.parse(result.stdout) };
}

const fact = (result, id, split) =>
  result.terms.find((term) => term.id === id && term.split === split);

test('documented invocation classifies the report example as uncoupled', () => {
  const result = check(fence(diagonal()));
  expect(result.code).toBe(0);
  expect(fact(result, 'applicability')).toMatchObject({ status: 'pass' });
  expect(fact(result, 'classification', 'report')).toMatchObject({
    status: 'pass',
    evidence: { value: 'uncoupled' },
  });
  expect(fact(result, 'claim', 'report')).toMatchObject({ status: 'pass' });
});

test.each([
  ['uncoupled', '0', '0', null],
  ['ordered', '0', 'X', null],
  ['coupled', 'X', 'X', ['total', 'precision']],
])('uses declared pairings to classify %s across all row and column permutations', (claim, format, accumulate, cycle) => {
  for (const reverseRows of [false, true]) {
    for (const reverseColumns of [false, true]) {
      const matrix = diagonal();
      matrix.claim = claim;
      matrix.rows[0].cells.format = format;
      matrix.rows[1].cells.accumulate = accumulate;
      if (reverseRows) matrix.rows.reverse();
      if (reverseColumns) matrix.columns.reverse();
      const result = check(fence(matrix));
      expect(result.code).toBe(0);
      const classification = fact(result, 'classification', 'report');
      expect(classification).toMatchObject({ status: 'pass', evidence: { value: claim } });
      expect(fact(result, 'claim', 'report').status).toBe('pass');
      if (cycle) {
        const witness = classification.evidence.cycle;
        expect(new Set(witness)).toEqual(new Set(cycle));
        expect(witness.at(-1)).toBe(witness[0]);
      }
    }
  }
});

test('classifies an acyclic chain including a transitive edge, and identifies a longer cycle', () => {
  const matrix = diagonal();
  matrix.columns.push('store');
  matrix.rows[0].cells.store = '0';
  matrix.rows[1].cells.store = '0';
  matrix.rows[1].cells.accumulate = 'X';
  matrix.rows.push({ fr: 'persist', dp: 'store', cells: { accumulate: 'X', format: 'X', store: 'X' } });
  matrix.claim = 'ordered';
  const chain = check(fence(matrix));
  expect(fact(chain, 'classification', 'report')).toMatchObject({
    status: 'pass',
    evidence: { value: 'ordered' },
  });
  matrix.rows[0].cells.store = 'X';
  matrix.claim = 'coupled';
  const loop = check(fence(matrix));
  expect(fact(loop, 'classification', 'report')).toMatchObject({
    status: 'pass',
    evidence: { value: 'coupled', cycle: ['total', 'precision', 'persist', 'total'] },
  });
});

test('a complete contradiction fails claim consistency and exits 0', () => {
  const matrix = diagonal();
  matrix.claim = 'coupled';
  const result = check(fence(matrix));
  expect(result.code).toBe(0);
  expect(fact(result, 'claim', 'report')).toMatchObject({
    status: 'fail',
    evidence: { declared: 'coupled', computed: 'uncoupled' },
  });
});

test('an unresolved cell keeps an asserted independent split unproven', () => {
  const matrix = diagonal();
  matrix.rows[0].cells.format = '?';
  const result = check(fence(matrix));
  expect(result.code).toBe(2);
  expect(fact(result, 'classification', 'report')).toMatchObject({
    status: 'unknown',
    evidence: { unknownCells: [{ fr: 'total', dp: 'format' }] },
  });
  expect(fact(result, 'claim', 'report').status).toBe('unknown');
});

test.each(['uncoupled', 'ordered'])('a known effect can disprove %s while classification stays unknown', (claim) => {
  const matrix = diagonal();
  matrix.columns.push('store');
  matrix.rows[0].cells.store = '?';
  matrix.rows[1].cells.store = '0';
  matrix.rows.push({ fr: 'persist', dp: 'store', cells: { accumulate: '0', format: '0', store: 'X' } });
  matrix.rows[1].cells.accumulate = 'X';
  if (claim === 'ordered') matrix.rows[0].cells.format = 'X';
  matrix.claim = claim;
  const result = check(fence(matrix));
  expect(result.code).toBe(2);
  expect(fact(result, 'classification', 'report')).toMatchObject({
    status: 'unknown',
    evidence: { value: 'unknown', unknownCells: [{ fr: 'total', dp: 'store' }] },
  });
  expect(fact(result, 'claim', 'report')).toMatchObject({
    status: 'fail',
    evidence: { declared: claim, computed: 'unknown' },
  });
});

test('an abstention retains the computed label and marks comparison n/a', () => {
  const matrix = diagonal();
  matrix.claim = 'unknown';
  const result = check(fence(matrix));
  expect(result.code).toBe(0);
  expect(fact(result, 'classification', 'report').evidence.value).toBe('uncoupled');
  expect(fact(result, 'claim', 'report')).toMatchObject({
    status: 'n/a',
    evidence: { declared: 'unknown', computed: 'uncoupled' },
  });
});

test.each(['shared', 'rectangular'])('a %s design retains known marks with no automatic classification', (shape) => {
  const matrix = diagonal();
  if (shape === 'shared') {
    matrix.rows[1].dp = 'accumulate';
    matrix.rows[1].cells.accumulate = 'X';
  } else {
    matrix.columns.push('storage');
    for (const row of matrix.rows) row.cells.storage = 'X';
  }
  const result = check(fence(matrix));
  expect(result.code).toBe(2);
  expect(fact(result, 'format', 'report').status).toBe('pass');
  expect(fact(result, 'classification', 'report')).toMatchObject({
    status: 'unknown',
    evidence: {
      relations: expect.arrayContaining([{ fr: 'total', dp: shape === 'shared' ? 'accumulate' : 'storage' }]),
    },
  });
  expect(fact(result, 'claim', 'report').status).toBe('unknown');
});

test('a primary zero contradicts the declared pairing', () => {
  const matrix = diagonal();
  matrix.rows[1].cells.format = '0';
  const result = check(fence(matrix));
  expect(result.code).toBe(2);
  expect(fact(result, 'format', 'report').status).toBe('pass');
  expect(fact(result, 'pairing', 'report')).toMatchObject({
    status: 'fail',
    fr: 'precision',
    dp: 'format',
  });
  expect(fact(result, 'classification', 'report').status).toBe('unknown');
});

test.each([
  ['unsupported-version', { version: 2 }],
  ['empty-split', { split: ' ' }],
  ['bad-parent', { parent: { split: 'report' } }],
  ['empty-columns', { columns: [] }],
  ['empty-column-id', { columns: ['accumulate', ''] }],
  ['duplicate-column', { columns: ['accumulate', 'accumulate'] }],
  ['empty-rows', { rows: [] }],
  ['empty-fr', { rows: [{ ...diagonal().rows[0], fr: '' }] }],
  ['duplicate-fr', { rows: [diagonal().rows[0], diagonal().rows[0]] }],
  ['empty-dp', { rows: [{ ...diagonal().rows[0], dp: '' }] }],
  ['unlisted-primary', { rows: [{ ...diagonal().rows[0], dp: 'ACCUMULATE' }] }],
  ['absent-cell', { rows: [{ ...diagonal().rows[0], cells: { accumulate: 'X' } }] }],
  ['extra-cell', { rows: [{ ...diagonal().rows[0], cells: { accumulate: 'X', format: '0', extra: 'X' } }] }],
  ['invalid-mark', { rows: [{ ...diagonal().rows[0], cells: { accumulate: 'X', format: 0 } }] }],
  ['invalid-claim', { claim: 'independent' }],
  ['missing-evidence', { evidence: undefined }],
  ['blank-evidence', { evidence: '\t ' }],
])('rejects schema error %s as incomplete while preserving valid siblings', (_label, patch) => {
  const matrix = { ...diagonal(), ...patch };
  const result = check(fence({ ...diagonal(), split: 'sibling' }) + fence(matrix));
  expect(result.code).toBe(2);
  expect(fact(result, 'format', 'sibling').status).toBe('pass');
  expect(fact(result, 'classification', 'sibling').status).toBe('pass');
  const invalid = matrix.split.trim() ? matrix.split : undefined;
  expect(fact(result, 'format', invalid)).toMatchObject({ status: 'fail', evidence: { reason: expect.any(String) } });
  expect(fact(result, 'classification', invalid).status).toBe('unknown');
});

test.each([
  ['bad JSON', raw('{"version":1,}')],
  ['non-object', raw('[]')],
  ['escaped duplicate object key', raw(JSON.stringify(diagonal()).replace('"format":"0"', '"format":"0","\\u0066ormat":"X"'))],
  ['unclosed fence', '````axstack-matrix\n{}\n```\n'],
  ['non-UTF-8 block', Buffer.concat([Buffer.from('```axstack-matrix\n"'), Buffer.from([255]), Buffer.from('"\n```\n')])],
])('rejects %s without discarding the preceding complete split', (_label, badBlock) => {
  const result = check(Buffer.concat([Buffer.from(fence(diagonal())), Buffer.from(badBlock)]));
  expect(result.code).toBe(2);
  expect(fact(result, 'classification', 'report').evidence.value).toBe('uncoupled');
  expect(fact(result, 'format')).toMatchObject({ status: 'fail', evidence: { reason: expect.any(String) } });
  expect(fact(result, 'classification').status).toBe('unknown');
});

test('an unclosed matrix block does not hide a later complete matrix', () => {
  const result = check('```axstack-matrix\n{\n' + fence(diagonal()));
  expect(result.code).toBe(2);
  expect(fact(result, 'format')).toMatchObject({ status: 'fail', evidence: { line: 1 } });
  expect(fact(result, 'classification', 'report')).toMatchObject({
    status: 'pass',
    evidence: { value: 'uncoupled' },
  });
});

function nested(split, parent, fr = 'total') {
  return { ...diagonal(), split, parent: { split: parent, fr } };
}

test('permits forward references, nested splits, and case-distinct independent roots', () => {
  const matrix = diagonal();
  matrix.columns = ['A', 'a', '__proto__'];
  matrix.rows = [
    { fr: 'reçu', dp: 'A', cells: { A: 'X', a: '0', ['__proto__']: '0' } },
    { fr: 'total', dp: 'a', cells: { A: '0', a: 'X', ['__proto__']: '0' } },
    { fr: 'Total', dp: '__proto__', cells: { A: '0', a: '0', ['__proto__']: 'X' } },
  ];
  const result = check([
    nested('grandchild', 'child'),
    nested('child', 'report'),
    nested('case-distinct-row', 'report', 'Total'),
    { ...diagonal(), split: 'Report' },
    matrix,
  ].map(fence).join(''));
  expect(result.code).toBe(0);
  for (const split of ['grandchild', 'child', 'case-distinct-row', 'Report', 'report']) {
    expect(fact(result, 'classification', split).evidence.value).toBe('uncoupled');
  }
});

test.each([
  ['unknown parent', [nested('child', 'absent')], ['child']],
  ['unknown parent row', [nested('child', 'report', 'Total')], ['child']],
  ['malformed ancestor', [nested('child', 'broken'), { ...diagonal(), split: 'broken', evidence: '' }], ['child', 'broken']],
  ['self-parent', [nested('child', 'child')], ['child']],
  ['repeated parent row', [nested('a', 'report'), nested('b', 'report')], ['a', 'b']],
  ['duplicate splits', [{ ...diagonal(), split: 'a' }, { ...diagonal(), split: 'a' }, nested('child', 'a')], ['a', 'a', 'child']],
])('rejects %s and keeps the independent root', (_label, candidates, invalid) => {
  const result = check([diagonal(), ...candidates].map(fence).join(''));
  expect(result.code).toBe(2);
  expect(fact(result, 'classification', 'report').status).toBe('pass');
  const failed = result.terms.filter(({ id, status }) => id === 'format' && status === 'fail');
  expect(failed.map(({ split }) => split)).toEqual(invalid);
  for (const split of invalid) expect(fact(result, 'classification', split).status).toBe('unknown');
});

test('reports an ancestry cycle and invalidates a descendant on a different parent row', () => {
  const result = check([
    nested('a', 'b'),
    nested('b', 'a'),
    nested('child', 'a', 'precision'),
    diagonal(),
  ].map(fence).join(''));
  expect(result.code).toBe(2);
  for (const split of ['a', 'b']) {
    expect(fact(result, 'format', split)).toMatchObject({
      status: 'fail',
      evidence: { cycle: ['a', 'b', 'a'] },
    });
  }
  expect(fact(result, 'format', 'child')).toMatchObject({
    status: 'fail',
    evidence: { parent: { split: 'a', fr: 'precision' } },
  });
  expect(fact(result, 'classification', 'child').status).toBe('unknown');
  expect(fact(result, 'classification', 'report').status).toBe('pass');
});

test('reports n/a for illustrative JSON and ignores lookalike openings inside other fences', () => {
  const example = fence(diagonal()).replace('axstack-matrix', 'json');
  const quotedFence = ['````text', fence(diagonal()).trimEnd(), '````', ''].join('\n');
  const unrelated = '```axstack-matrix-example\n{}\n```\n';
  const result = check(example + quotedFence + unrelated);
  expect(result.code).toBe(0);
  expect(result.terms).toEqual([expect.objectContaining({ id: 'applicability', status: 'n/a' })]);
});

test.each([
  ['a nested list', '- Design\n    - Split\n\n', '      ', 4],
  ['a blockquote', '', '> ', 1],
  ['a list inside a quote', '> 1. Design\n>\n', '>    ', 3],
])('checks the contradiction in a matrix within %s and keeps a later top-level sibling', (_label, prefix, indent, line) => {
  const matrix = { ...diagonal(), split: 'contained' };
  matrix.rows[0].cells.format = 'X';
  const inside = fence(matrix).trimEnd().split('\n').map((text) => indent + text).join('\n');
  const result = check(`${prefix}${inside}\n\n${fence(diagonal())}`);
  expect(result.code).toBe(0);
  expect(fact(result, 'applicability').evidence.blocks).toBe(2);
  expect(fact(result, 'format', 'contained')).toMatchObject({ status: 'pass', evidence: { line } });
  expect(fact(result, 'claim', 'contained')).toMatchObject({
    status: 'fail',
    evidence: { declared: 'uncoupled', computed: 'ordered' },
  });
  expect(fact(result, 'claim', 'report').status).toBe('pass');
});

test('ignores matrix text inside Markdown literal examples', () => {
  const example = fence(diagonal()).trimEnd();
  const examples = [
    'Prose quotes "> ```axstack-matrix" and uses ``` `axstack-matrix` ``` inline.',
    ['````markdown', `- Design\n\n${example.split('\n').map((line) => `    ${line}`).join('\n')}`, example, '````'].join('\n'),
    example.split('\n').map((line) => `    ${line}`).join('\n'),
    ['> ````text', ...example.split('\n').map((line) => `> ${line}`), '> ````'].join('\n'),
    ['<pre>', example, '</pre>'].join('\n'),
    ['<!--', example, '-->'].join('\n'),
  ];
  const result = check(examples.join('\n\n'));
  expect(result.code).toBe(0);
  expect(result.terms).toEqual([expect.objectContaining({ id: 'applicability', status: 'n/a' })]);
});

const matrixTable = '| a |\n|---|\n';

test.each([
  ['table followed by backticks', matrixTable, '', '```', 3],
  ['table followed by tildes', matrixTable, '', '~~~', 3],
  ['table in a nested list', '- Design\n  - Split\n\n    | a |\n    |---|\n', '    ', '```', 6],
  ['table in a blockquote', '> | a |\n> |---|\n', '> ', '```', 3],
  ['referenced footnote', 'Split rationale[^1].\n\n[^1]: Evidence\n\n', '    ', '```', 5],
])('checks the exact fence line for %s', (_name, intro, prefix, marker, line) => {
  const matrix = { ...diagonal(), split: 'nested' };
  matrix.rows[0].cells.format = 'X';
  const contained = [`${marker}axstack-matrix`, JSON.stringify(matrix), marker]
    .map((part) => prefix + part).join('\n');
  const result = check(`${intro}${contained}\n\n${fence(diagonal())}`);
  expect(result.code).toBe(0);
  expect(fact(result, 'format', 'nested')).toMatchObject({ status: 'pass', evidence: { line } });
  expect(fact(result, 'claim', 'nested')).toMatchObject({
    status: 'fail',
    evidence: { declared: 'uncoupled', computed: 'ordered' },
  });
  expect(fact(result, 'claim', 'report').status).toBe('pass');
});

test.each([
  ['an outer fence', '````markdown\n', '\n````', ''],
  ['an HTML comment', '<!--\n', '\n-->', ''],
  ['raw HTML', '<details>\n', '\n</details>', ''],
  ['indented code', '', '', '    '],
])('keeps a table and apparent matrix inside %s literal', (_name, start, end, prefix) => {
  const example = (matrixTable + fence(diagonal())).trimEnd().split('\n').map((line) => prefix + line).join('\n');
  const result = check(`${start}${example}${end}\n`);
  expect(result.code).toBe(0);
  expect(result.terms).toEqual([expect.objectContaining({ id: 'applicability', status: 'n/a' })]);
});

test('preserves a partial contradiction immediately after a table', () => {
  const matrix = { ...diagonal(), split: 'partial' };
  matrix.columns.push('display');
  matrix.rows[0].cells.format = 'X';
  matrix.rows[0].cells.display = '?';
  matrix.rows[1].cells.display = '0';
  matrix.rows.push({ fr: 'display', dp: 'display', cells: { accumulate: '0', format: '0', display: 'X' } });
  const result = check(matrixTable + fence(matrix));
  expect(result.code).toBe(2);
  expect(fact(result, 'format', 'partial')).toMatchObject({ status: 'pass', evidence: { line: 3 } });
  expect(fact(result, 'classification', 'partial').status).toBe('unknown');
  expect(fact(result, 'claim', 'partial').status).toBe('fail');
});

test('reports an unresolved apparent fence and retains a known sibling', () => {
  const ambiguous = ['Paragraph with an indented continuation', '    ~~~axstack-matrix', '    {}', '    ~~~'];
  const result = check([...ambiguous, '', fence(diagonal())].join('\n'));
  expect(result.code).toBe(2);
  expect(fact(result, 'format')).toMatchObject({ status: 'fail', evidence: { line: 2 } });
  expect(fact(result, 'classification')).toMatchObject({ status: 'unknown', evidence: { line: 2 } });
  expect(fact(result, 'claim', 'report').status).toBe('pass');
});

test('a dedented fence cannot close a matrix opened inside a blockquote', () => {
  const result = check([
    '> ```axstack-matrix',
    `> ${JSON.stringify(diagonal())}`,
    '```',
    '```',
    '',
    fence({ ...diagonal(), split: 'sibling' }),
  ].join('\n'));
  expect(result.code).toBe(2);
  expect(fact(result, 'format')).toMatchObject({ status: 'fail', evidence: { line: 1 } });
  expect(fact(result, 'classification', 'sibling').status).toBe('pass');
});

test('a fence indented inside a matrix body remains literal JSON input', () => {
  const result = check([
    '   ```axstack-matrix',
    `   ${JSON.stringify(diagonal())}`,
    '    ```',
    '   ```',
  ].join('\n'));
  expect(result.code).toBe(2);
  expect(fact(result, 'format')).toMatchObject({ status: 'fail', evidence: { line: 1 } });
});

test('reads Markdown tilde fences with CRLF and closes on a longer marker', () => {
  const doc = ['  ~~~axstack-matrix', JSON.stringify(diagonal()), ' ~~~~~  ', ''].join('\r\n');
  const result = check(doc);
  expect(result.code).toBe(0);
  expect(fact(result, 'classification', 'report').evidence.value).toBe('uncoupled');
});

test('binds compact, byte-stable output to the exact input and helper version', () => {
  const bytes = Buffer.from(`Café\r\n${fence(diagonal())}`);
  const first = check(bytes);
  expect(first.version).toBe(1);
  expect(first.documentSha256).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'));
  expect(first.helperVersion).toMatch(/^\d+\.\d+\.\d+$/);
  expect(check(bytes).stdout).toBe(first.stdout);
  expect(check(Buffer.concat([bytes, Buffer.from('\n')])).documentSha256).not.toBe(first.documentSha256);
});

test('shows help and rejects bad invocation, absent input, and permission errors', () => {
  expect(invoke(['--help'])).toMatchObject({ code: 0, stdout: expect.stringContaining('--input <markdown-path>'), stderr: '' });
  const unreadable = `${fixtures}/unreadable.md`;
  writeFileSync(unreadable, '');
  chmodSync(unreadable, 0);
  for (const args of [
    [], ['--input'], ['--help', '--input'], ['--no-such-flag'], ['--input', '--help'],
    ['--input', `${fixtures}/absent.md`], ['--input', unreadable], ['--input', fixtures],
  ]) {
    expect(invoke(args)).toMatchObject({ code: 1, stdout: '', stderr: expect.stringMatching(/\S/) });
  }
});
