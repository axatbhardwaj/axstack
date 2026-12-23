import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeTable } from '../../skills/axstack/scripts/proof-record.js';
import { compareTable } from '../../skills/axstack/scripts/proof-table.js';
import { ticketDigest } from '../../skills/axstack/scripts/scope-audit.js';

const scratch = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/proof-table-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const [base, head] = ['a', 'b'].map(char => char.repeat(40));
const link = 'https://github.com/user-attachments/assets/one';
const ticket = { requirementIds: ['expired-invite'], proof: [{ requirement: 'expired-invite', name: 'Expired invite is refused', kinds: ['ui'] }] };
const record = {
  format: 'axstack-proof/1', base, head, ticketDigest: ticketDigest(ticket),
  requirements: [{ requirement: 'expired-invite', builtIn: ['src/invites.ts'], commit: head, result: '410, as expected',
    proof: [{ role: 'screenshot', summary: 'Refusal page', url: link, sha256: 'd'.repeat(64) }] }],
};
const table = writeTable({ ticket, record });
const rows = table.split('\n').slice(2, 5).join('\n');
const forged = rows.replace('410', '200');
const compare = body => compareTable({ ticket, record, body });
const beside = copy => [`${copy}\n\n${table}`, `${table}\n\n${copy}`];
const refused = (body, reason) => expect(compare(body) ?? 'accepted', body).toMatch(reason);

test('the exact table passes and any edit to it fails', () => {
  for (const body of [table, `${table}\n`, `Text\n\n${table}\n\nMore`, table.replaceAll('\n', '\r\n'), table.replaceAll('\n', '\r')]) expect(compare(body), body).toBeNull();
  for (const body of ['', rows, table.replace('410', '200'), table.replace('Expired', 'Old'), table.replace(link, `${link}2`),
    table.replace(/fingerprint=\w+/, `fingerprint=${'e'.repeat(64)}`), table.replace(' as ', '  as '), table.replace('<!-- /axstack-proof -->', '')]) {
    refused(body, /differs from the proof record/);
  }
  for (const copy of [table, '<!-- axstack-proof -->', '<!--/AXSTACK-PROOF -->']) for (const body of beside(copy)) refused(body, /exactly one/);
  const replaced = structuredClone(record);
  replaced.requirements[0].proof[0].sha256 = 'e'.repeat(64);
  expect(compareTable({ ticket, record: replaced, body: table })).toMatch(/differs/);
});

test('only listed HTML may stand beside the table', () => {
  // The first group once hid a forged table from this check while GitHub showed it.
  const tags = ['iframe', 'title', 'textarea', 'noembed', 'noframes', 'noscript', 'xmp', 'plaintext', 'style', 'script', 'template', 'svg', 'math', 'select',
    'object', 'applet', 'marquee', 'button', 'div', 'span', 'b', 'sub', 'kbd', 'constructor', 'x-y'];
  for (const tag of tags) {
    for (const copy of [`<${tag}>\n\n${forged}\n\n</${tag}>`, `<${tag.toUpperCase()} x="1">`, `text <${tag}>`]) for (const body of beside(copy)) refused(body, /HTML that is not allowed|above the proof table/);
  }
  for (const attribute of ['hidden', 'style="display:none"', 'onerror="x"', 'class="x"']) {
    for (const tag of ['p', 'em', 'details', 'img', 'h1']) refused(`${table}\n\n<${tag} ${attribute}>`, /HTML that is not allowed|above the proof table/);
  }
});

test('the table must be visible outside every other element', () => {
  const [shown] = /<table>[\s\S]*<\/table>/.exec(Bun.markdown.html(table));
  for (const body of [`~~~\n${table}\n~~~`, `\`\`\`md\n${table}\n\`\`\``, `~~~\n\n${table}`, `<pre>\n\n${table}\n\n</pre>`, `<pre>\n${table}\n</pre>`,
    ...['details', 'blockquote', 'ul', 'p', 'em', 'table'].flatMap(tag => [`<${tag}>\n\n${table}`, `<${tag}>\n\n${table}\n\n</${tag}>`]),
    `<details><summary>x</summary>\n\n${table}\n\n</details>`,
    // Opened inside a paragraph or closed out of order, these still wrap the table in a browser.
    ...['Notes <details>', 'Notes <details><summary>x</summary>', '- a <details>', '# H <details>', '> q <details>', '**b <details>**', '<em><details></em>',
      '<details><p></details>', '<details><summary>s</summary>\n\n| </details> |\n|---|\n| x |', '<details>\n\n| a |\n|---|\n| </details> |', '<details>\n\n> </details>',
      '<details>\n\n- </details>', '<details>\n\n**</details>**', '<details>\n\n# </details>', '<details><summary></details>', '<details>\n\n[</details>](https://e.org)', '| a <details> |\n|---|', 'x <blockquote>', '<ul><li></ul>'].flatMap(open => [`${open}\n\n${table}`, `${open}\n\n${table}\n\n</details>`]), `<details open="\n\n${table}`]) {
    for (const extra of ['', `\n\n<!--\n${shown}\n-->`]) refused(`${body}${extra}`, /hides or changes|not allowed|above the proof table/);
  }
  // Harmless HTML can hide the table when it is unfinished or left open, so none may come first.
  for (const copy of ['<details', 'text <details', '<details\n', '<details open="', '<img alt="', '<!--', '<!-->', 'x <!-- a', '<br', '</details>', '<details>\nx\n</details>',
    '<img src="https://example.org/a.png">', '**<details**', '- <details', '> <details', '| <details |\n|---|', '# <details', '[<details](https://example.org)', '<ifr<br>ame>', '<!-- <details -->']) {
    refused(`${copy}\n\n${table}`, /above the proof table|not allowed|hides or changes/);
  }
  // GitHub can draw a table or any heading as a formula, which this check cannot read.
  for (const math of ['\\text{Requi}\\text{rement}', 'Require\\hspace{0pt}ment', '\\begin{array}{c}Requirement\\end{array}']) {
    for (const copy of [`$${math}$`, `x $\`${math}\`$`, `$$\n${math}\n$$`, `$a\n${math}$`, `> $$${math}$$`, `\`\`\`math\n${math}\n\`\`\``, `- ~~~ math\n  ${math}\n  ~~~`,
      `| $${math}$ |\n|---|`]) for (const body of beside(copy)) refused(body, /formulas/);
  }
  for (const note of ['x[^1]\n\n[^1]: note', '> [^a]: note', '- [^long name]: note']) for (const body of beside(note)) refused(body, /footnote/);
});

test('no second table with the proof headings is accepted', () => {
  const names = ['Requirement', '&#82;equirement', 'REQUIREMENT', '**Require**ment', '`Requirement`', '[Requirement](https://example.org)', '\uff32equirement',
    'Requirement:', '~~Requirement~~', '![Requirement](https://example.org/a.png)', '<img alt="&#82;equirement" src="https://example.org/a.png">', '<img alt="Require&shy;ment" src="https://example.org/a.png">',
    ...['[Requirement]:#', 'Requirement &', 'Requirement <', '&#82equirement', '&#x52;equirement &amp;', '# Requirement', '&lt;Requirement&gt;', '<Requirement>', '`Requirement'].map(alt => `<img src="https://example.org/a.png" alt="${alt}">`), 'Requirement<!-- </tr> -->', 'Require<!-->ment<!-- end -->',
    'Require<!--->ment<!-- end -->', 'Require<!-- a --!>ment<!-- b -->', 'Require<?a?>ment', 'Require<br>ment',
    ...['200b', 'ad', '34f', 'fe0f', '2800', '3164', '1d159', '2060'].map(code => `Require${String.fromCodePoint(parseInt(code, 16))}ment`), 'Require&#8203;ment'];
  const copies = [...names.map(name => forged.replace('Requirement', name)), forged.replace('Built in', 'Built&nbsp;in'), forged.replace('Built in', 'Built\u2800in'),
    forged.replace(/^/gm, '> '), forged.replace(/^/gm, '  ').replace('  ', '- '), forged.replace(/^\|(?!-)/gm, '| |').replace('|---', '|---|---'),
    forged.replace(/\|$/gm, '| &nbsp; |').replace('| &nbsp; |\n| Exp', '|---|\n| Exp'), forged.replace(/^\| (.*) \|$/gm, '$1'),
    `<details>\n\n${forged}\n\n</details>`,
    forged.replace(/\|$/gm, '| Note |').replace('| Note |\n| Exp', '|---|\n| Exp'), forged.replace(/^\|(?!-)/gm, '| Nr |').replace('|---', '|---|---')];
  for (const name of ['"Requirement"', 'Requirement &amp;', '<details><summary>Requirement</summary>z</details>', 'The requirement', 'Requirement <br> name', '\\<Requirement\\>', '&lt;b&gt;Requirement',
    ...['&#0000000082;', '&#x0000000052;', '&#00082'].map(r => `<img alt="${r}equirement" src="https://example.org/a.png">`)]) copies.push(forged.replace('Requirement', name));
  for (const name of ['Require<img alt="x" width="1" height="1" src="https://example.org/a.png">ment', 'Require![x](https://example.org/a.png)ment', '![Require](https://example.org/a.png)ment',
    '$Require{}ment$', '$Require\\\\,ment$']) copies.push(forged.replace('Requirement', () => name));
  copies.push(forged.replace('Proof', '"Proof"'), forged.replace('Built in', '"Built in"'), forged.replace('Commit', "'Commit'"));
  const cells = forged.split('\n').map(line => line.slice(2, -2).split(line.includes('---') ? '|' : ' | '));
  for (const order of [[0, 1, 2, 5, 3, 4], [1, 0, 2, 3, 4], [4, 3, 2, 1, 0], [0, 5, 1, 5, 2, 5, 3, 5, 4]]) {
    copies.push(cells.map((line, row) => `|${order.map(i => row === 1 ? '---' : line[i] ?? 'Owner').join('|')}|`).join('\n'));
  }
  for (const copy of copies) for (const body of beside(copy)) refused(body, /second proof table|not allowed|above the proof table/);
  // A heading row further down reads as a table of its own.
  refused(`${table}\n\n| Other | b | c | d | e |\n|---|---|---|---|---|\n| Requirement | Built in | Proof | Commit | Result |`, /second proof table/);
});

test('raw HTML is told apart from Markdown and code', () => {
  const html = Bun.markdown.html(forged);
  for (const copy of [html, html.replace(/<\/?t(head|body)>/g, '').replaceAll('th>', 'td>'), html.replace('Requirement', '<table><tr><td></td></tr></table>Requirement'),
    '<table><tr><th>Requirement<th>Built in<th>Proof<th>Commit<th>Result</table>', html.replace('Requirement', '&#82;equirement'),
    '<TABLE\n>', '</td>', '<input type="file">', '<p>', '<h1>x</h1>', '<!-- <iframe> -->', '<details>\n`<table>`\n</details>']) for (const body of beside(copy)) refused(body, /HTML that is not allowed|above the proof table/);
  // Text that shows up only in one way of rendering must not cancel out a real tag.
  for (const [tag, copy] of [['iframe', `<iframe>\n\n${forged}\n\n</iframe>`], ['table', '<table><tr><th>&#82;equirement</th></tr></table>']]) {
    const names = ['iframe', 'table', 'tr', 'th', 'td'].map(name => `&lt;${name} `).join('').repeat(9);
    for (const decoy of [`<!--\n\n[x]: https://example.org "${names}"\n\n-->`, `<!-- ${names} -->`, `\`${names}\``, `[t<br title='](https://example.org "${names}")'>`]) {
      for (const body of [...beside(`${decoy}\n\n${copy}`), ...beside(`${copy}\n\n${decoy}`)]) expect(compare(body) ?? 'accepted', `${tag} ${body}`).toMatch(/HTML that is not allowed|above the proof table/);
    }
  }
  for (const attribute of ['hidden', 'style="display:none"', 'onclick="x"']) {
    for (const copy of [`<br ${attribute}>`, `<details><summary ${attribute}>x</summary></details>`]) refused(`${table}\n\n${copy}`, /not allowed/);
  }
  for (const copy of ['<details>\nx <iframe>\n</details>', '<details>\n  x\n\ty <iframe>\n</details>', '<br>\n**<iframe>**', '<!-- a\n\nb <iframe> -->', '<!-- \0iframe> -->', 'x <?a > ?> y', '<?a\n\nb', '<!DOCTYPE html>', '<![CDATA[x]]>', '<div title="\n\nx', '| <u>a</u> |\n|---|', '# <b>x</b>', '[<kbd>x</kbd>](https://example.org)']) {
    for (const body of beside(copy)) refused(body, /HTML that is not allowed|above the proof table/);
  }
  for (const text of ['Use `<table>`, &lt;iframe&gt; and a <3 b.', '`x`<y is true', '<y is less than z', 'x[^1] and a[1]', 'It costs $5 or $6.\n\nSee `$HOME` in C:\\temp',
    '~~~sh\necho "$A\\n" "$B"\n~~~', '`echo "$A\\n" "$B"`', '$a + b$ and $$c$$']) expect(compare(`${table}\n\n${text}`), text).toBeNull();
  for (const text of ['Use `<table>`, `<!--`, &lt;iframe&gt; and a <3 b.', '```mermaid\nA["x<br/>y"]\n```', '<!-- axstack-scope: src/** -->', 'a<br>b<br/>c<br />d', '<https://example.org> <me@example.org>'
  ]) expect(compare(`${text}\n\n${table}`), text).toBeNull();
});

test('ordinary PR text is accepted', () => {
  const before = `## Problem\n\nAn expired invite works. See [it](https://example.org/1 "t"), <https://example.org/2>, \`<iframe>\` and a < b.\n\n1. one\n2. two\n\n- [x] done\n\nA line<br>break <!-- note -->, [a note][later] and axstack-proof/1.\n\n${''
    }| Requirement | Built in |\n|:-:|--:|\n| **Other** \`x\` | [table](https://example.org)<br>~~a~~ |\n`;
  const after = `### Limits\n\n> Quoted\n\nInline <details><summary>s</summary>t</details> note.\n\n<details open>\n<summary>More</summary>\n\nText\n\n</details>\n\n| One cell |\n|---|\n| Requirement \\| Built in \\| Proof \\| Commit \\| Result |\n\n${''
    }<img width="400" height="200" alt="Screen" src="${link}" />\n![Screen](${link})\n\n~~~html\n<table><iframe>\n~~~\n\n---\n\n${''
    }<!-- axstack-author labs=claude -->\n<!-- axstack-scope: src/** -->\n\nAdded by a bot. See [it](https://example.org/axstack-proof.json) and \`<!-- axstack-proof-exception -->\`.\n\n[later]: https://example.org/later\n`;
  const aligned = '| a | b | c |\n|--:|:-:|:--|\n| 1 | 2 | 3 |';
  for (const body of [...beside(aligned), `${before}\n${table}\n\n[later]: https://example.org/later`, `${table}\n\n${after}`, `${before}\n${table}\n\n${after}`]) expect(compare(body), body).toBeNull();
});

test('bad input returns a reason instead of throwing', () => {
  for (const input of [undefined, null, 1, {}, { ticket, record }, { ticket, record, body: 1 }]) expect(compareTable(input)).toBe('PR body is missing');
  for (const change of [{ ticket: null }, { record: null }, { record: { ...record, head: base } }, { ticket: { ...ticket, outcome: 'changed' } }]) {
    expect(compareTable({ ticket, record, body: table, ...change })).toMatch(/^no table can be written: /);
  }
});

test('the command line prints a match or the reason', () => {
  const save = (name, value) => {
    writeFileSync(`${scratch}/${name}`, typeof value === 'object' && !(value instanceof Uint8Array) ? JSON.stringify(value) : value);
    return `${scratch}/${name}`;
  };
  const run = (...args) => {
    const r = Bun.spawnSync([process.execPath, '--no-env-file', `${import.meta.dir}/../../skills/axstack/scripts/proof-table.js`, ...args]);
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  const files = ['--ticket', save('ticket', ticket), '--record', save('record', record)];
  expect(run(...files, '--body', save('body', `Text\n\n${table}\n`))).toEqual({ code: 0, out: 'match\n', err: '' });
  expect(run(...files, '--body', save('edited', table.replace('410', '200')))).toEqual({ code: 2, out: 'PR table differs from the proof record\n', err: '' });
  expect(run('--help')).toMatchObject({ code: 0, out: expect.stringContaining('details') });
  for (const args of [[], files, [...files, '--body'], [...files, '--body', `${scratch}/absent`], [...files, '--body', save('latin', Uint8Array.of(0xff))],
    [...files, '--body', files[1], '--body', files[1]], ['--typo', files[1]]]) expect(run(...args), args.join(' ')).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/^proof table: /) });
});
