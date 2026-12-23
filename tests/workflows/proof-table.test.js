import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeTable } from '../../skills/axstack/scripts/proof-record.js';
import { compareTable } from '../../skills/axstack/scripts/proof-table.js';
import { ticketDigest } from '../../skills/axstack/scripts/scope-audit.js';

const scratch = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/proof-table-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const [base, head] = ['a', 'b'].map(char => char.repeat(40));
const link = 'https://github.com/user-attachments/assets/one';
function fixture(result = '410, as expected') {
  const ticket = { requirementIds: ['expired-invite'], proof: [{ requirement: 'expired-invite', name: 'Expired invite is refused', kinds: ['ui'] }] };
  const record = {
    format: 'axstack-proof/1', base, head, ticketDigest: ticketDigest(ticket),
    requirements: [{ requirement: 'expired-invite', builtIn: ['src/invites.ts', 'src/a.ts'], commit: head, result,
      proof: [{ role: 'screenshot', summary: 'Refusal page', url: link, sha256: 'd'.repeat(64) }] }],
  };
  return { ticket, record, table: writeTable({ ticket, record }) };
}
const { ticket, record, table } = fixture();

// What GitHub returned for this exact block on 23 December 2026.
const cells = (result = '410, as expected', first = 'Requirement') => `<table role="table">
<thead>
<tr>
<th>${first}</th>
<th>Built in</th>
<th>Proof</th>
<th>Commit</th>
<th>Result</th>
</tr>
</thead>
<tbody>
<tr>
<td>Expired invite is refused</td>
<td><code class="notranslate">src/invites.ts</code><br><code class="notranslate">src/a.ts</code></td>
<td>screenshot: <a href="${link}">Refusal page</a></td>
<td><code class="notranslate">bbbbbbb</code></td>
<td>${result}</td>
</tr>
</tbody>
</table>`;
const wrap = inner => `<markdown-accessiblity-table>${inner}</markdown-accessiblity-table>`;
const shown = wrap(cells());
const forged = wrap(cells('200, as expected'));
const compare = (html, body = table) => compareTable({ ticket, record, body, html });
const refused = (html, reason, body) => expect(compare(html, body) ?? 'accepted', html).toMatch(reason);

test('the exact block passes when GitHub shows its table, and any edit fails', () => {
  for (const body of [table, `Text\n\n${table}\n\nMore`, table.replaceAll('\n', '\r\n')]) expect(compare(`<p dir="auto">Text</p>\n${shown}`, body), body).toBeNull();
  for (const body of ['', table.replace('410', '200'), table.replace('Expired', 'Old'), table.replace(link, `${link}2`),
    table.replace(/fingerprint=\w+/, `fingerprint=${'e'.repeat(64)}`), table.replace('<!-- /axstack-proof -->', '')]) refused(shown, /differs from the proof record/, body);
  for (const copy of [table, '<!-- axstack-proof -->', '<!--/AXSTACK-PROOF -->']) refused(shown, /exactly one/, `${table}\n\n${copy}`);
  expect(compare(shown, `${table}\n\nSee axstack-proof/1 and \`<!-- axstack-proof-exception -->\`.`)).toBeNull();
  const replaced = structuredClone(record);
  replaced.requirements[0].proof[0].sha256 = 'e'.repeat(64);
  expect(compareTable({ ticket, record: replaced, body: table, html: shown })).toMatch(/differs/);
});

test('readers must see that table, once and outside every other element', () => {
  for (const html of ['<p dir="auto">Text</p>', `<pre class="notranslate"><code class="notranslate">| Requirement | Built in | Proof | Commit | Result |</code></pre>`,
    shown.replaceAll(/<\/?(?:markdown-|table)[^>]*>/g, ''), forged, shown.replace('Refusal page', 'Other'), shown.replace(link, `${link}2`), shown.replace(/<a [^>]*>Refusal page<\/a>/, 'Refusal page'),
    shown.replace('<td><code class="notranslate">bbbbbbb</code></td>\n', ''), shown.replace('</tbody>', '<tr><td>More</td><td>x</td><td>x</td><td>x</td><td>x</td></tr></tbody>')]) {
    refused(html, /does not show the proof table/);
  }
  // The real block could sit in a code sample beside an altered copy, so the copy must match exactly.
  const swap = (from, to) => shown.replace(from, () => to);
  for (const html of [swap('410, as', '410 , as'), swap('410, as expected', '<del>410, as expected</del>'), swap('410, as expected', '410, as expected \u274c'), swap('410, as', '410, <a href="https://example.org">as</a>'),
    swap('410, as expected', '410, as expected<img src="https://example.org/x.png" alt="">'), swap('<br>', ''), swap('<br>', ' '), swap('>Refusal page<', '>Refusal  page<'), swap('</a>', '</a><a href="https://example.org"></a>'),
    swap('410, as expected', '<details><summary>410, as expected</summary>no</details>'), swap('410, as expected', '<math-renderer>410, as expected</math-renderer>'), swap('410, as expected', '<input type="checkbox">410, as expected')]) {
    refused(html, /does not show the proof table/, `${table}\n\n~~~\nx\n~~~`);
  }
  for (const [open, close] of [['<details><summary>Details</summary>', '</details>'], ['<blockquote>', '</blockquote>'], ['<ul dir="auto"><li>', '</li></ul>'], ['<div class="markdown-alert" dir="auto">', '</div>'],
    ['<section data-footnotes="" class="footnotes"><ol dir="auto"><li>', '</li></ol></section>']]) {
    refused(`${open}${shown}${close}`, /does not show the proof table/);
  }
});

test('no second table with the proof headings is accepted', () => {
  const copies = [forged, shown, `<details><summary>x</summary>${forged}</details>`, `<section data-footnotes="" class="footnotes">${forged}</section>`, `<blockquote>${forged}</blockquote>`,
    ...['REQUIREMENT', '"Requirement"', '&quot;Requirement&quot;', 'Requirement &amp;', 'The requirement', '<strong>Require</strong>ment', '<code class="notranslate">Requirement</code>',
      '<a href="https://example.org">Requirement</a>', 'Require<a href="x"><img src="https://example.org/a.png" alt="x" width="1"></a>ment', '<img src="https://example.org/a.png" alt="Requirement">',
      'Require<br>ment', 'Require\u200bment', 'Require\u2800ment', 'Require&nbsp;ment', '\uff32equirement', '<details><summary>Requirement</summary>z</details>',
      '<math-renderer class="js-inline-math">$Require{}ment$</math-renderer>'].map(name => wrap(cells('200', name))),
    forged.replace('<th>Commit</th>', '<th>Owner</th>\n<th>Commit</th>'), forged.replace('<th>Requirement</th>\n<th>Built in</th>', '<th>Built in</th>\n<th>Requirement</th>'),
    forged.replaceAll('<th>', '<td>').replaceAll('</th>', '</td>')];
  for (const copy of copies) for (const html of [`${copy}\n${shown}`, `${shown}\n${copy}`]) refused(html, /second proof table/);
});

test('GitHub content that could draw a table is refused', () => {
  // Markdown never nests tables or spans cells, so these were written by hand.
  for (const inner of [`<table role="table"><tbody><tr><td>${cells('200')}</td></tr></tbody></table>`, '<table role="table"><tbody><tr><td rowspan="2">Requirement</td></tr></tbody></table>',
    '<table role="table"><tbody><tr><th colspan="2">Requirement</th></tr></tbody></table>', `<table role="table"><tbody><tr><td>${shown}</td></tr></tbody></table>`]) {
    for (const html of [`${shown}\n${inner}`, `${inner}\n${shown}`]) refused(html, /HTML table/);
  }
  for (const math of ['$\\text{Requi}\\text{rement}$', '$$\\begin{array}{c}x\\end{array}$$', '$Require\\hspace{0pt}ment$']) {
    refused(`${shown}\n<p dir="auto"><math-renderer class="js-inline-math">${math}</math-renderer></p>`, /formula/);
  }
  for (const tag of ['kbd', 'dl', 'picture', 'ruby', 'marquee', 'constructor']) refused(`${shown}\n<p dir="auto">a <${tag}>b</${tag}></p>`, new RegExp(`HTML that is not allowed .*${tag}`));
});

test('ordinary PR text is accepted', () => {
  const before = `<h2 dir="auto">Problem</h2>\n<p dir="auto">An <strong>expired</strong> invite works, <em>see</em> <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/1">#1</a>.<br>a &lt; b <del>c</del></p>
<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked=""> done</li></ul><ol dir="auto"><li>one</li></ol>
<markdown-accessiblity-table><table role="table"><thead><tr><th align="center">Requirement</th><th>Built in</th></tr></thead><tbody><tr><td><tt>x</tt></td><td>y</td></tr></tbody></table></markdown-accessiblity-table>`;
  const after = `<h3 dir="auto">Limits</h3><blockquote><p dir="auto">Quoted</p></blockquote><details open=""><summary>More</summary><p dir="auto">Text</p></details><hr>
<div class="markdown-alert markdown-alert-note" dir="auto"><p class="markdown-alert-title"><svg class="octicon"><path d="M0 8"></path></svg>Note</p></div>
<div class="highlight highlight-source-js"><pre class="notranslate"><span class="pl-k">let</span> a</pre></div>
<section class="js-render-needs-enrichment"><div data-json="{}"><pre>flowchart TB</pre></div><span><svg><circle></circle></svg></span></section>
<p dir="auto"><a href="${link}"><img src="${link}" alt="Screen" width="400"></a> <math-renderer class="js-inline-math">$a + b$</math-renderer> x<sup><a href="#fn">1</a></sup> <g-emoji class="g-emoji">x</g-emoji></p>
<markdown-accessiblity-table><table role="table"><tbody><tr><td>Requirement, built in, proof, commit and result</td></tr></tbody></table></markdown-accessiblity-table>`;
  for (const html of [`${before}\n${shown}`, `${shown}\n${after}`, `${before}\n${shown}\n${after}`]) expect(compare(html), html).toBeNull();
});

test('text that GitHub rewrites still matches', () => {
  for (const [result, html] of [
    ['Seen in https://github.com/o/r/pull/7 & fine', 'Seen in <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/7">o/r#7</a> &amp; fine'],
    ['See https://github.com/o/r/issues/7', 'See <a class="issue-link js-issue-link" href="https://github.com/o/r/issues/7">#7</a>'],
    ['By @someone in #12', 'By <a class="user-mention notranslate" href="https://github.com/someone">@someone</a> in <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/12">#12</a>'],
    [`Built ${'c'.repeat(40)}`, `Built <a class="commit-link" href="https://github.com/o/r/commit/${'c'.repeat(40)}"><tt>ccccccc</tt></a>`],
    [`Built https://github.com/o/r/commit/${'c'.repeat(40)}`, `Built <a class="commit-link" href="https://github.com/o/r/commit/${'c'.repeat(40)}">o/r@<tt>ccccccc</tt></a>`],
    ['Done \u{1f389} at 12:30:45', 'Done \u{1f389} at 12:30:45'], ['See https://example.org/a?b=1&c=2.', 'See <a href="https://example.org/a?b=1&amp;c=2" rel="nofollow">https://example.org/a?b=1&amp;c=2</a>.'],
    ['Built 3242849', `Built <a class="commit-link" href="https://github.com/o/r/commit/3242849${'c'.repeat(33)}"><tt>3242849</tt></a>`],
    ['Mail me@example.org', 'Mail <a href="mailto:me@example.org">me@example.org</a>'], ['On https://github.com/o/r/pull/7#issuecomment-1', 'On <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/7#issuecomment-1">o/r#7 (comment)</a>'],
    ['a <b> "c" \'d\' | `e`', 'a &lt;b&gt; "c" \'d\' | `e`'],
  ]) {
    const value = fixture(result);
    expect(compareTable({ ...value, body: value.table, html: wrap(cells(html)) }), result).toBeNull();
  }
  const issue = (repo, number, text) => `See <a class="issue-link js-issue-link" href="https://github.com/${repo}/pull/${number}">${text}</a>`;
  for (const [result, html] of [['See #12', 'See #13'], ['See #12', issue('o/r', 13, '#13')], ['See https://github.com/o/r/pull/7', issue('x/r', 7, '#7')], ['See https://github.com/o/r/pull/7', issue('o/r', 77, '#7')],
    [`Built ${'c'.repeat(40)}`, `Built <a class="commit-link" href="https://github.com/o/r/commit/${'d'.repeat(40)}"><tt>ccccccc</tt></a>`], ['Done :tada:', 'Done \u274c']]) {
    const value = fixture(result);
    expect(compareTable({ ...value, body: value.table, html: wrap(cells(html)) }), html).toMatch(/does not show/);
  }
});

test('bad input returns a reason instead of throwing', () => {
  for (const input of [undefined, null, 1, {}, { ticket, record }, { ticket, record, body: 1, html: shown }]) expect(compareTable(input)).toBe('PR body is missing');
  for (const html of [undefined, null, 1, '', ' ']) expect(compareTable({ ticket, record, body: table, html })).toBe('GitHub rendering of the PR body is missing');
  for (const change of [{ ticket: null }, { record: null }, { record: { ...record, head: base } }, { ticket: { ...ticket, outcome: 'changed' } }]) {
    expect(compareTable({ ticket, record, body: table, html: shown, ...change })).toMatch(/^no table can be written: /);
  }
});

test('the command line prints a match or the reason', () => {
  const save = (name, value) => {
    writeFileSync(`${scratch}/${name}`, value instanceof Uint8Array ? value : JSON.stringify(value));
    return `${scratch}/${name}`;
  };
  const run = (...args) => {
    const r = Bun.spawnSync([process.execPath, '--no-env-file', `${import.meta.dir}/../../skills/axstack/scripts/proof-table.js`, ...args]);
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  const files = ['--ticket', save('ticket', ticket), '--record', save('record', record)];
  expect(run(...files, '--pr', save('pr', { number: 1, body: table, body_html: shown }))).toEqual({ code: 0, out: 'match\n', err: '' });
  expect(run(...files, '--pr', save('forged', { body: table, body_html: forged })).code).toBe(2);
  expect(run(...files, '--pr', save('source', { body: table }))).toEqual({ code: 2, out: 'GitHub rendering of the PR body is missing\n', err: '' });
  expect(run(...files, '--pr', save('null', null))).toEqual({ code: 2, out: 'PR body is missing\n', err: '' });
  expect(run('--help')).toMatchObject({ code: 0, out: expect.stringContaining('application/vnd.github.full+json') });
  for (const args of [[], files, [...files, '--pr'], [...files, '--pr', `${scratch}/absent`], [...files, '--pr', save('latin', Uint8Array.of(0xff))],
    [...files, '--pr', files[1], '--pr', files[1]], ['--typo', files[1]]]) expect(run(...args), args.join(' ')).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/^proof table: /) });
});
