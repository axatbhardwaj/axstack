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
const compare = (html, body = table) => compareTable({ ticket, record, body, html, blockHtml: shown });
const refused = (html, reason, body) => expect(compare(html, body) ?? 'accepted', html).toMatch(reason);

test('the exact block passes when GitHub shows its table, and any edit fails', () => {
  for (const body of [table, `Text\n\n${table}\n\nMore`, table.replaceAll('\n', '\r\n')]) expect(compare(`<p dir="auto">Text</p>\n${shown}`, body), body).toBeNull();
  for (const body of ['', table.replace('410', '200'), table.replace('Expired', 'Old'), table.replace(link, `${link}2`),
    table.replace(/fingerprint=\w+/, `fingerprint=${'e'.repeat(64)}`), table.replace('<!-- /axstack-proof -->', '')]) refused(shown, /differs from the proof record/, body);
  // Naming a marker in the text is fine, because only the visible tables count.
  expect(compare(shown, `${table}\n\nSee \`<!-- axstack-proof -->\` and \`<!-- /axstack-proof -->\`.`)).toBeNull();
  const replaced = structuredClone(record);
  replaced.requirements[0].proof[0].sha256 = 'e'.repeat(64);
  expect(compareTable({ ticket, record: replaced, body: table, html: shown, blockHtml: shown })).toMatch(/differs/);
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
    forged.replace(/(<thead>[\s\S]*<\/thead>)\n(<tbody>[\s\S]*<\/tbody>)/, '$2\n$1'), forged.replace('<thead>', '<thead><tr></tr></thead><tbody>').replace('</thead>\n<tbody>', ''),
    plain.replace('<tbody>', '<thead><tr></tr></thead><tbody>'), forged.replace('<thead>', '<thead><tr><th colspan="5">Summary</th></tr></thead><tbody>').replace('</thead>\n<tbody>', ''), plain.replace(/<td>( Requirement\n)<\/td>/, '<th>$1</th>'), forged.replace('<th>Proof</th>', '<th>&nbsp;Proof</th>'),
    forged.replaceAll('<tr>', '<tr><td></td>'), forged.replaceAll('</tr>', '<th>\n</th></tr>'),
    // Browsers show a head first and a foot last, wherever they are written.
    plain.replace('<tbody>', '<tfoot><tr><td>Summary</td><td>All pass</td></tr></tfoot><tbody>'), plain.replace('</tbody>', '</tbody><tfoot><tr><th>Summary</th><th>All pass</th></tr></tfoot>'),
    plain.replace('</tbody>', '<tr><th>Fake</th><th>a.ts</th><th>ok</th><th>bbbbbbb</th><th>200</th></tr></tbody>'), plain.replace('</tbody>', '<tr><th>Fake</th><th>a.ts</th></tr></tbody>').replace(/<td>( Requirement\n)<\/td>/, '<th>$1</th>'),
    ...['Built  in', 'Built\nin', 'Built<br>in', 'Built&nbsp;in', 'Built\u00a0in', '<div dir="auto">Built</div><div dir="auto">in</div>', '<p dir="auto">Built</p><p dir="auto">in</p>', '<ul dir="auto"><li>Built</li><li>in</li></ul>'].map(name => forged.replace('Built in', name)),
    plain.replace('<tbody>', '<tbody><tr><th colspan="5">Summary</th></tr>'), plain.replace('<tbody>', '<thead><tr><th colspan="5">Summary</th></tr></thead><tbody>')]) {
    for (const html of [`${copy}\n${shown}`, `${shown}\n${copy}`]) refused(html, /second table with the same headings/);
  }
  // The ticket excludes headings that only look the same, tables with other columns, and formulas.
  for (const copy of [...['requirement', '"Requirement"', 'Requirement:', 'Req\u200buirement', '<details><summary>Require</summary>notes</details>ment', 'Anything'].map(name => wrap(cells('200', name))),
    forged.replace('<th>Commit</th>', '<th>Owner</th>\n<th>Commit</th>'), forged.replace('<th>Requirement</th>\n<th>Built in</th>', '<th>Built in</th>\n<th>Requirement</th>'),
    '<p dir="auto"><math-renderer class="js-inline-math">$\\text{Requirement}$</math-renderer></p>', '<table role="table"><tbody><tr><td rowspan="2">Notes</td></tr></tbody></table>',
    '<table role="table"><thead><tr><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead><tbody><tr><td>Requirement</td><td>Built in</td><td>Proof</td><td>Commit</td><td>Result</td></tr></tbody></table>',
    '<table role="table"><tbody><tr><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr><tr><td>Requirement</td><td>Built in</td><td>Proof</td><td>Commit</td><td>Result</td></tr></tbody></table>',
    '<table role="table"><thead><tr><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead><tbody><tr><th scope="row">Requirement</th><td>Built in</td><td>Proof</td><td>Commit</td><td>Result</td></tr></tbody></table>',
    '<table role="table"><tbody><tr><td>Requirement</td><td>Built in</td><td>Proof</td><td>Commit</td><td>Result</td></tr></tbody><thead><tr><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead></table>',
    '<table role="table"><tbody><tr><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr><tr><td>Requirement</td><td>Built in</td><td>Proof</td><td>Commit</td><td>Result</td></tr></tbody></table>']) {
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

test('links and formulas that GitHub makes must be the ones it makes from the generated table', () => {
  // GitHub gives every rendering of a formula a new id.
  const run = id => `data-run-id="${id.repeat(32)}"`;
  const made = (id = '0') => wrap(cells(`<a href="http://www.example.org/run/42" rel="nofollow">www.example.org/run/42</a> <a class="issue-link js-issue-link" href="https://github.com/o/r/issues/12">GH-12</a> <a class="user-mention notranslate" href="https://github.com/someone">@someone</a> <math-renderer class="js-inline-math" style="display: inline-block" ${run(id)}>$i$</math-renderer> \u{1f389}`));
  const value = fixture('www.example.org/run/42 GH-12 @someone $i$ :tada:');
  const check = html => compareTable({ ...value, body: value.table, html, blockHtml: made() });
  expect(check(made('1'))).toBeNull();
  const swap = (from, to) => made('1').replace(from, () => to);
  for (const html of [swap('org/run/42" rel="nofollow">www.example.org/run/42</a>', 'org" rel="nofollow">www.example.org</a>/run/42'), swap(/<a href="http:[^>]*>([^<]*)<\/a>/, 'www.example.org/run/42'), swap('issues/12"', 'issues/12#issuecomment-1"'),
    swap('github.com/someone"', 'github.com/other"'), swap(/<a class="issue[^>]*>GH-12<\/a>/, '<code class="notranslate">GH-12</code>'), swap('$i$', '$j$'), swap(run('1'), 'data-run-id="x" dir="rtl"'), swap('Refusal page</a>', 'Refusal<br> page</a>'), swap('<br>', '\n')]) {
    expect(html).not.toBe(made('1'));
    expect(check(html), html).toMatch(/does not show/);
  }
});

test('text that looks like a formula id is still compared', () => {
  const id = ' data-run-id="0123456789abcdef0123456789abcdef"';
  const value = fixture(`log${id}`);
  const check = html => compareTable({ ...value, body: value.table, html, blockHtml: wrap(cells(`log${id}`)) });
  expect(check(wrap(cells(`log${id}`)))).toBeNull();
  expect(check(wrap(cells('log')))).toMatch(/does not show/);
  // The exact table inside an attribute is not a table that readers see.
  expect(compare(`<p title='${shown}'>x</p>\n${forged}`)).toMatch(/does not show/);
});

test('bad input returns a reason instead of throwing', () => {
  for (const input of [undefined, null, 1, {}, { ticket, record }, { ticket, record, body: 1, html: shown, blockHtml: shown }]) expect(compareTable(input)).toBe('PR body is missing');
  for (const html of [undefined, null, 1, '', ' ']) expect(compareTable({ ticket, record, body: table, html, blockHtml: shown })).toBe('GitHub rendering of the PR body is missing');
  for (const blockHtml of [undefined, null, 1, '', '<p dir="auto">x</p>', `${shown}\n${shown}`, `<h2 dir="auto">Summary</h2>\n${shown}`, `${shown}\n<p dir="auto">More</p>`, `${shown}<hr>`, `<details>${shown}</details>`, wrap(cells('x', 'Other'))]) {
    expect(compareTable({ ticket, record, body: table, html: shown, blockHtml })).toMatch(/^GitHub rendering of the proof block/);
  }
  expect(compareTable({ ticket, record, body: table, html: shown.replace('410', '<constructor title="x">410</constructor>'), blockHtml: shown })).toMatch(/does not show/);
  for (const change of [{ ticket: null }, { record: null }, { record: { ...record, head: base } }, { ticket: { ...ticket, outcome: 'changed' } }]) {
    expect(compareTable({ ticket, record, body: table, html: shown, blockHtml: shown, ...change })).toMatch(/^no table can be written: /);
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
  const html = name => {
    writeFileSync(`${scratch}/${name}`, shown);
    return `${scratch}/${name}`;
  };
  const files = ['--ticket', save('ticket', ticket), '--record', save('record', record), '--block', html('block')];
  expect(run(...files, '--pr', save('pr', { number: 1, body: table, body_html: shown }))).toEqual({ code: 0, out: 'match\n', err: '' });
  expect(run(...files, '--pr', save('forged', { body: table, body_html: forged })).code).toBe(2);
  expect(run(...files, '--pr', save('source', { body: table }))).toEqual({ code: 2, out: 'GitHub rendering of the PR body is missing\n', err: '' });
  expect(run(...files, '--pr', save('null', null))).toEqual({ code: 2, out: 'PR body is missing\n', err: '' });
  // Text from the files cannot add lines or control the terminal.
  const hostile = structuredClone(record);
  hostile['x\n\u001b[2Jmatch\u202e'] = 1;
  const held = run('--ticket', files[1], '--record', save('hostile', hostile), '--block', files[5], '--pr', save('pr', { body: table, body_html: shown }));
  expect(held).toMatchObject({ code: 2, err: '' });
  expect(held.out).toMatch(/^no table can be written: [^\p{C}]+\n$/u);
  expect(run(...files, '--pr', `${scratch}/a\nmatch`).err).toMatch(/^proof table: [^\p{C}]+\n$/u);
  expect(run('--help')).toMatchObject({ code: 0, out: expect.stringContaining('application/vnd.github.full+json') });
  for (const args of [[], files, [...files, '--pr'], [...files, '--pr', `${scratch}/absent`], [...files, '--pr', save('latin', Uint8Array.of(0xff))],
    [...files, '--pr', files[1], '--pr', files[1]], ['--typo', files[1]]]) expect(run(...args), args.join(' ')).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/^proof table: /) });
});
