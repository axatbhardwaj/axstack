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
    swap('410, as expected', '<details><summary>410, as expected</summary>no</details>'), swap('410, as expected', '<input type="checkbox">410, as expected'),
    swap('<td>410', '<td dir="rtl">410'), swap('<table role="table">', '<table role="table" dir="rtl">'), swap('<tbody>', '<tbody dir="rtl">'), swap('<code class="notranslate">bbb', '<code class="notranslate" dir="rtl">bbb'), swap(`<a href="${link}"`, `<a dir="rtl" href="${link}"`),
    swap('410, as', '<a href="http://410">410</a>, as'), swap('410, as', '<a href="mailto:410">410</a>, as'), swap('410, as expected', '410, as expected&#1114112;')]) {
    refused(html, /does not show the proof table/, `${table}\n\n~~~\nx\n~~~`);
  }
  // Browsers show a footer last, and show a plain line break inside a cell as a space.
  const [, heading, row] = /<thead>\n(<tr>[\s\S]*?<\/tr>)\n<\/thead>\n<tbody>\n(<tr>[\s\S]*?<\/tr>)/.exec(shown);
  for (const html of [swap('<br>', '\n'), swap('<tbody>', '<tfoot>').replace('</tbody>', '</tfoot>'), swap(`<thead>\n${heading}\n</thead>`, `<tfoot>${heading}</tfoot>`), swap('<thead>', '<caption>Old</caption><thead>'),
    swap('<thead>', '<colgroup><col></colgroup><thead>'), swap('<thead>', '<tbody>').replace('</thead>', '</tbody>'), swap(row, '').replace('</thead>', `${row}</thead>`), swap(heading, heading.replaceAll('th>', 'td>')), swap(row, row.replaceAll('td>', 'th>'))]) {
    refused(html, /does not show the proof table/, `${table}\n\n~~~\nx\n~~~`);
  }
  for (const [open, close] of [['<details><summary>Details</summary>', '</details>'], ['<blockquote>', '</blockquote>'], ['<ul dir="auto"><li>', '</li></ul>'], ['<div class="markdown-alert" dir="auto">', '</div>'],
    ['<section data-footnotes="" class="footnotes"><ol dir="auto"><li>', '</li></ol></section>']]) {
    refused(`${open}${shown}${close}`, /does not show the proof table/);
  }
});

test('a second table with the same headings fails, and disguised ones are left to the reviewers', () => {
  const plain = `<table role="table"><tbody><tr>${['Requirement', 'Built in', 'Proof', 'Commit', 'Result'].map(name => `<td> ${name}\n</td>`).join('')}</tr></tbody></table>`;
  for (const copy of [forged, shown, plain, `<details><summary>x</summary>${forged}</details>`, `<section data-footnotes="" class="footnotes">${forged}</section>`, `<blockquote>${forged}</blockquote>`,
    `<table role="table"><tbody><tr><td>${forged}</td></tr></tbody></table>`, forged.replace('<th>Proof</th>', '<th><strong>Proof</strong></th>'),
    plain.replace('<tbody>', '<tbody><tr></tr><tr><td> </td><td></td></tr>'), plain.replace('<tbody>', '<tbody><tr><td>\u200b</td></tr><tr><td>Proof of the fix</td></tr>'), forged.replace('<thead>', '<thead><tr><th></th></tr>'), forged.replace('<thead>', '<thead><tr><th>Old</th></tr>'),
    forged.replace(/(<thead>[\s\S]*<\/thead>)\n(<tbody>[\s\S]*<\/tbody>)/, '$2\n$1')]) {
    for (const html of [`${copy}\n${shown}`, `${shown}\n${copy}`]) refused(html, /second table with the same headings/);
  }
  // The ticket excludes headings that only look the same, tables with other columns, and formulas.
  for (const copy of [...['requirement', '"Requirement"', 'Requirement:', 'Req\u200buirement', '<details><summary>Require</summary>notes</details>ment', 'Anything'].map(name => wrap(cells('200', name))),
    forged.replace('<th>Commit</th>', '<th>Owner</th>\n<th>Commit</th>'), forged.replace('<th>Requirement</th>\n<th>Built in</th>', '<th>Built in</th>\n<th>Requirement</th>'),
    '<p dir="auto"><math-renderer class="js-inline-math">$\\text{Requirement}$</math-renderer></p>', '<table role="table"><tbody><tr><td rowspan="2">Notes</td></tr></tbody></table>',
    '<table role="table"><thead><tr><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead><tbody><tr><td>Requirement</td><td>Built in</td><td>Proof</td><td>Commit</td><td>Result</td></tr></tbody></table>']) {
    for (const html of [`${copy}\n${shown}`, `${shown}\n${copy}`]) expect(compare(html), html).toBeNull();
  }
});

test('other HTML is fine, but no wrapper can hide the table', () => {
  // GitHub closes every element, so a wrapper is always visible in the page.
  for (const tag of ['kbd', 'dl', 'picture', 'ruby', 'sub', 'div', 'span', 'constructor']) {
    expect(compare(`<p dir="auto">a <${tag}>b</${tag}></p>\n${shown}\n<${tag}>c</${tag}>`), tag).toBeNull();
    refused(`<${tag}>${shown}</${tag}>`, /does not show the proof table/);
    refused(shown.replace('410, as expected', `<${tag}>410, as expected</${tag}>`), /does not show the proof table/);
  }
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
<markdown-accessiblity-table><table role="table"><thead><tr><th>Requirement, built in, proof, commit and result</th></tr></thead><tbody><tr><td>x</td></tr></tbody></table></markdown-accessiblity-table>`;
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
    ['On www.example.org/a now', 'On <a href="http://www.example.org/a" rel="nofollow">www.example.org/a</a> now'], ['See o/r#12 and other/repo#3', 'See <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/12">#12</a> and <a class="issue-link js-issue-link" href="https://github.com/other/repo/issues/3">other/repo#3</a>'],
    ['See O/R#12 and O/r@135e6ee120', `See <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/12">#12</a> and <a class="commit-link" href="https://github.com/o/r/commit/135e6ee120${'c'.repeat(30)}"><tt>135e6ee120</tt></a>`],
    ['By @org/Team', 'By <a class="team-mention js-team-mention notranslate" href="https://github.com/orgs/org/teams/team">@org/team</a>'], ['Mail a.b+c@mail.example.org', 'Mail <a href="mailto:a.b+c@mail.example.org">a.b+c@mail.example.org</a>'],
    ['Full https://github.com/o/r/commit/135e6ee120#diff', `Full <a class="commit-link" href="https://github.com/o/r/commit/135e6ee120#diff">o/r@135e6ee120#diff</a>`],
    ['By @MixedCase now', 'By <a class="user-mention notranslate" href="https://github.com/mixedcase">@mixedcase</a> now'],
    ['Built 135e6ee120 ok', `Built <a class="commit-link" href="https://github.com/o/r/commit/135e6ee120${'c'.repeat(30)}"><tt>135e6ee</tt></a> ok`],
    ['Built o/r@135e6ee120', `Built <a class="commit-link" href="https://github.com/o/r/commit/135e6ee120${'c'.repeat(30)}"><tt>135e6ee120</tt></a>`],
    ['With $i$ set', 'With <math-renderer class="js-inline-math">$i$</math-renderer> set\n'], ['A &amp;lt; b', 'A &amp;amp;lt; b'],
    ['Mail me@example.org', 'Mail <a href="mailto:me@example.org">me@example.org</a>'], ['On https://github.com/o/r/pull/7#issuecomment-1', 'On <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/7#issuecomment-1">o/r#7 (comment)</a>'],
    ['See https://github.com/Own/Repo/pull/7 ok', 'See <a class="issue-link js-issue-link" href="https://github.com/own/repo/pull/7">own/repo#7</a> ok'], ['Mail mailto:me@example.org ok', 'Mail <a href="mailto:me@example.org">mailto:me@example.org</a> ok'],
    [`Built https://github.com/Own/Repo/commit/${'c'.repeat(40)}`, `Built <a class="commit-link" href="https://github.com/own/repo/commit/${'c'.repeat(40)}">own/repo@<tt>ccccccc</tt></a>`],
    ['See Own/Repo#12', 'See <a class="issue-link js-issue-link" href="https://github.com/own/repo/pull/12">own/repo#12</a>'], ['$i$ set', '\n<math-renderer class="js-inline-math">$i$</math-renderer> set'],
    ['a <b> "c" \'d\' | `e`', 'a &lt;b&gt; "c" \'d\' | `e`'],
  ]) {
    const value = fixture(result);
    expect(compareTable({ ...value, body: value.table, html: wrap(cells(html)) }), result).toBeNull();
  }
  const issue = (repo, number, text) => `See <a class="issue-link js-issue-link" href="https://github.com/${repo}/pull/${number}">${text}</a>`;
  for (const [result, html] of [['See #12', 'See #13'], ['See #12', issue('o/r', 13, '#13')], ['See https://github.com/o/r/pull/7', issue('x/r', 7, '#7')], ['See https://github.com/o/r/pull/7', issue('o/r', 77, '#7')],
    [`Built ${'c'.repeat(40)}`, `Built <a class="commit-link" href="https://github.com/o/r/commit/${'d'.repeat(40)}"><tt>ccccccc</tt></a>`], ['Done :tada:', 'Done \u274c'],
    ['See o/r#12', issue('x/r', 12, '#12')], ['See #12', issue('x/r', 12, 'x/r#12')], ['See #12', issue('fork/r', 12, 'fork#12')], ['Built 135e6ee120', `Built <a class="commit-link" href="https://github.com/fork/r/commit/135e6ee120${'c'.repeat(30)}">fork@<tt>135e6ee120</tt></a>`], ['Built 135e6ee120', `Built <a class="commit-link" href="https://github.com/x/r/commit/135e6ee120${'c'.repeat(30)}">x/r@<tt>135e6ee120</tt></a>`], ['See o/r#12', issue('o/r', 120, '#120')], ['By @someone', 'By <a class="user-mention notranslate" href="https://github.com/other">@other</a>'],
    ['Built 135e6ee120', `Built <a class="commit-link" href="https://github.com/o/r/commit/135e6ee999${'c'.repeat(30)}"><tt>135e6ee</tt></a>`], ['Built x/r@135e6ee120', `Built <a class="commit-link" href="https://github.com/o/r/commit/135e6ee120${'c'.repeat(30)}"><tt>135e6ee</tt></a>`],
    ['See o/r#12', 'See <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/12#issuecomment-1">#12 (comment)</a>'], ['See #12', 'See <a class="issue-link js-issue-link" href="https://github.com/o/r/pull/12#issuecomment-1">#12</a>'],
    ['Built 135e6ee120', `Built <a class="commit-link" href="https://github.com/o/r/commit/135e6ee120${'c'.repeat(30)}#commitcomment-1"><tt>135e6ee</tt></a>`],
    ['By @someone', 'By <a href="mailto:@someone">@someone</a>'], ['On build@local', 'On <a href="mailto:build@local">build@local</a>'], ['By @someone', 'By <a class="user-mention notranslate" href="https://github.com/other">@someone</a>'],
    ['See #12', 'See <code class="notranslate">#12</code>'], ['By @someone', 'By <code class="notranslate">@someone</code>'], ['Mail me@example.org', 'Mail <code class="notranslate">me@example.org</code>'],
    ['With $i$', 'With <math-renderer>$j$</math-renderer>'], ['a b', 'a\nb'], ['ab', '\n\nab'], ['ab', 'ab\n\n'], ['Mail mailto:me@example.org', 'Mail <a href="mailto:you@example.org">mailto:me@example.org</a>'],
    ['See https://github.com/Own/Repo/pull/7#Note', 'See <a class="issue-link js-issue-link" href="https://github.com/own/repo/pull/7#note">own/repo#7</a>']]) {
    const value = fixture(result);
    expect(compareTable({ ...value, body: value.table, html: wrap(cells(html)) }), html).toMatch(/does not show/);
  }
});

test('a table that GitHub writes again for a formula still matches', () => {
  // GitHub then puts a line break around cells that start or end with an element.
  const value = fixture('With $i$ set');
  const html = wrap(cells('With <math-renderer class="js-inline-math">$i$</math-renderer> set')).replace(/<td>(<code[\s\S]*?<\/code>)<\/td>/g, '<td>\n$1\n</td>').replace('Refusal page</a></td>', 'Refusal page</a>\n</td>');
  expect(html).toContain('<td>\n<code class="notranslate">src/invites.ts</code><br>');
  expect(compareTable({ ...value, body: value.table, html })).toBeNull();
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
  // Text from the files cannot add lines or control the terminal.
  const hostile = structuredClone(record);
  hostile['x\n\u001b[2Jmatch\u202e'] = 1;
  const held = run('--ticket', files[1], '--record', save('hostile', hostile), '--pr', save('pr', { body: table, body_html: shown }));
  expect(held).toMatchObject({ code: 2, err: '' });
  expect(held.out).toMatch(/^no table can be written: [^\p{C}]+\n$/u);
  expect(run(...files, '--pr', `${scratch}/a\nmatch`).err).toMatch(/^proof table: [^\p{C}]+\n$/u);
  expect(run('--help')).toMatchObject({ code: 0, out: expect.stringContaining('application/vnd.github.full+json') });
  for (const args of [[], files, [...files, '--pr'], [...files, '--pr', `${scratch}/absent`], [...files, '--pr', save('latin', Uint8Array.of(0xff))],
    [...files, '--pr', files[1], '--pr', files[1]], ['--typo', files[1]]]) expect(run(...args), args.join(' ')).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/^proof table: /) });
});
