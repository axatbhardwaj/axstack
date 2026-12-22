import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import {
  PROOF_ROLES, checkRecord, compareTable, fingerprint, samePatch, writeTable,
} from '../../skills/axstack/scripts/proof-record.js';
import { ticketDigest } from '../../skills/axstack/scripts/scope-audit.js';

const scratch = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/proof-record-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: `${scratch}/.gitconfig`, GIT_CONFIG_NOSYSTEM: '1' };
const BASE = 'a'.repeat(40), HEAD = 'b'.repeat(40), OTHER = 'c'.repeat(40), HASH = 'd'.repeat(64);
const link = 'https://github.com/user-attachments/assets/one';

// One valid companion set for each kind; the web3 result is simulated.
const extras = {
  web3: { web3: { network: 'Sepolia', expected: '1 USDC', actual: '1 USDC', mode: 'simulated' } },
  provider: { provider: 'recorded' },
};
const item = role => ({
  role, summary: `Shows ${role}`,
  ...(['screenshot', 'video'].includes(role) && { url: link, sha256: HASH }), ...(role === 'run' && { url: link }),
});
function fixture(kinds = ['ui'], entry = {}, revisions = {}) {
  const { base = BASE, head = HEAD } = revisions;
  const ticket = {
    id: 'invites', requirementIds: ['expired-invite', 'later-email'],
    proof: [
      { requirement: 'later-email', name: 'Email is sent', kinds: ['background'], expected: 'Sent', laterPr: 'email-ticket' },
      { requirement: 'expired-invite', name: 'Expired invite is refused', kinds, expected: '410' },
    ],
  };
  const record = {
    format: 'axstack-proof/1', base, head, ticketDigest: ticketDigest(ticket),
    requirements: [{
      requirement: 'expired-invite', builtIn: ['src/invites.ts'], commit: head, result: '410, as expected',
      proof: kinds.flatMap(kind => kind === 'infra' ? ['run'] : PROOF_ROLES[kind] ?? []).map(item),
      ...Object.assign({}, ...kinds.map(kind => extras[kind])), ...entry,
    }],
  };
  return { ticket, record };
}
const check = (value, more = {}) => checkRecord({ ...value, base: BASE, head: HEAD, samePatch: () => false, ...more });
const valid = { errors: [], missing: {}, moved: false };
const absent = (...roles) => ({ ...valid, missing: { 'expired-invite': roles } });
function refused(value, message, more) {
  expect(check(value, more).errors.join('\n')).toContain(message);
}

test('each kind passes with its own roles and lists the ones left out', () => {
  expect(PROOF_ROLES).toEqual({
    ui: ['screenshot'], 'ui-motion': ['screenshot', 'video'], web3: ['verification'],
    endpoint: ['request-response', 'failure-response'], 'bug-fix': ['before', 'after'],
    background: ['trigger', 'saved-result'], migration: ['migration-run', 'new-structure'],
    provider: ['provider-response'], infra: ['run', 'dry-run'], 'no-visible-change': ['checks'],
  });
  for (const [kind, roles] of Object.entries(PROOF_ROLES)) {
    expect(check(fixture([kind])), kind).toEqual(valid);
    expect(check(fixture([kind], { proof: [] })), kind).toEqual(absent(...(kind === 'infra' ? ['run'] : roles)));
  }
  expect(check(fixture(['ui', 'ui-motion'], { proof: [] }))).toEqual(absent('screenshot', 'video'));
  // An excepted role still counts as missing here, because the PR check subtracts what Council covered.
  expect(check(fixture(['web3'], { proof: [], web3: undefined, exception: HASH }))).toEqual(absent('verification'));
});

test('companion facts are required and never contradict each other', () => {
  const dry = [{ role: 'dry-run', summary: 'Plan only' }];
  expect(check(fixture(['infra'], { proof: dry, afterMerge: 'Integration owner' }))).toEqual(valid);
  refused(fixture(['infra'], { proof: dry }), 'afterMerge');
  refused(fixture(['infra'], { proof: [{ role: 'run', summary: 'Passed' }] }), 'url');
  refused(fixture(['web3'], { web3: undefined }), 'web3');
  refused(fixture(['provider'], { provider: undefined }), 'provider');
  refused(fixture(['provider'], { provider: 'live' }), 'provider');
  const { web3 } = extras.web3;
  expect(check(fixture(['web3'], { web3: { ...web3, mode: 'live', transaction: link } }))).toEqual(valid);
  refused(fixture(['web3'], { web3: { ...web3, mode: 'live' } }), 'transaction');
  refused(fixture(['web3'], { web3: { ...web3, transaction: link } }), 'transaction');
});

test('attachments need a fingerprint and exactly one way to inspect them', () => {
  const shot = more => fixture(['ui'], { proof: [{ ...item('screenshot'), ...more }] });
  expect(check(shot({ url: undefined, private: true }))).toEqual(valid);
  refused(shot({ sha256: undefined }), 'sha256');
  refused(shot({ url: undefined }), 'url or private');
  refused(shot({ private: true }), 'url or private');
  for (const url of ['http://github.com/a', 'https://user@github.com/a', 'https://github.com/a) | x', 'https://github.com/a\n'])
    refused(shot({ url }), 'url');
  refused(shot({ sha256: HASH.toUpperCase() }), 'sha256');
  refused(shot({ caption: 'typo' }), 'caption');
  refused(fixture(['no-visible-change'], { proof: [{ ...item('checks'), sha256: HASH }] }), 'url or private');
  refused(fixture(['no-visible-change'], { proof: [item('checks'), { role: 'chekcs', summary: 'x' }] }), 'role');
});

test('records cover exactly the approved requirements and never throw on bad input', () => {
  const { ticket, record } = fixture();
  const [entry] = record.requirements;
  refused({ ticket: { ...ticket, outcome: 'changed' }, record }, 'ticketDigest');
  for (const [requirements, message] of [
    [[], 'expired-invite'], [[entry, entry], 'expired-invite'],
    [[entry, { ...entry, requirement: 'later-email' }], 'later-email'],
    [[entry, { ...entry, requirement: 'invented' }], 'invented'],
  ]) refused({ ticket, record: { ...record, requirements } }, message);
  refused({ ticket, record: { ...record, extra: 1 } }, 'extra');
  for (const builtIn of [[], ['../x'], ['/etc/x'], ['a', 'a']]) refused(fixture(['ui'], { builtIn }), 'builtIn');
  for (const result of [' ', '\u200b', '\u034f', '\ufe0f', '\u3164', '\ud800']) refused(fixture(['ui'], { result }), 'result');
  expect(check(fixture(['ui'], { result: 'A\ufe0f' }))).toEqual(valid);
  for (const bad of [null, 1, [], {}, { requirements: [null] }]) {
    expect(check({ ticket, record: bad }).errors).not.toEqual([]);
    expect(check({ ticket: bad, record }).errors).not.toEqual([]);
  }
});

test('replacing one attachment changes the fingerprint and key order does not', () => {
  const { record } = fixture(['ui-motion']);
  const replaced = structuredClone(record);
  replaced.requirements[0].proof[1].sha256 = 'e'.repeat(64);
  expect(fingerprint(record)).toMatch(/^[a-f0-9]{64}$/);
  expect(fingerprint(replaced)).not.toBe(fingerprint(record));
  expect(fingerprint(Object.fromEntries(Object.entries(record).reverse()))).toBe(fingerprint(record));
});

test('proof from another commit is refused and a moved base needs an identical patch', () => {
  const value = fixture();
  refused(value, 'head', { head: OTHER, samePatch: () => true });
  refused(fixture(['ui'], { commit: OTHER }), 'commit');
  const seen = [];
  const moved = answer => check(value, { base: OTHER, samePatch: old => { seen.push(old); return answer; } });
  expect(moved(true)).toEqual({ ...valid, moved: true });
  for (const answer of [false, undefined, 'yes']) {
    expect(moved(answer)).toMatchObject({ errors: [expect.stringContaining('base')], moved: false });
  }
  expect(new Set(seen)).toEqual(new Set([BASE]));
  refused(value, 'base', { base: OTHER, samePatch: undefined });
});

function repository() {
  const repo = mkdtempSync(`${scratch}/repo-`);
  const git = (...args) => {
    const r = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args), { env });
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    return r.stdout.toString().trim();
  };
  const commit = (file, text) => {
    if (file) writeFileSync(`${repo}/${file}`, text);
    git('add', '.');
    git('commit', '-qm', 'fixture', '--allow-empty');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'main');
  const root = commit('app', 'one\n');
  const empty = commit();
  git('checkout', '-qb', 'pr');
  const first = commit('app', 'two\n');
  const head = commit('extra', 'new\n');
  git('checkout', '-q', 'main');
  const unrelated = commit('docs', 'moved\n');
  return { repo, root, empty, first, head, unrelated };
}

test('a moved base passes only while Git shows the same PR changes', () => {
  const { repo, root, empty, first, head, unrelated } = repository();
  const same = (oldBase, base, where = repo) => samePatch(where, { oldBase, base, head });
  expect(same(empty, unrelated)).toBe(true);
  expect(same(root, empty)).toBe(true); // The merge base moved while the changes did not.
  expect(same(empty, first)).toBe(false); // Part of the PR landed, so its own diff shrank.
  expect(same(unrelated, empty)).toBe(false); // The new base does not contain the old one.
  for (const bad of [OTHER, 'main', '--all', undefined]) expect(same(bad, unrelated)).toBe(false);
  expect(same(empty, unrelated, `${scratch}/absent`)).toBe(false);
});

const row = (value, name) => writeTable(value).split('\n').find(line => line.startsWith(`| ${name}`));

test('the table states plainly what was and was not proven', () => {
  const value = fixture();
  expect(writeTable(value)).toBe([
    `<!-- axstack-proof fingerprint=${fingerprint(value.record)} -->`, '',
    '| Requirement | Built in | Proof | Commit | Result |', '|---|---|---|---|---|',
    `| Expired invite is refused | \`src/invites.ts\` | screenshot: [Shows screenshot](${link}) | \`bbbbbbb\` | 410, as expected |`,
    '| Email is sent | - | Delivered later in email-ticket | - | Not in this PR |', '',
    '<!-- /axstack-proof -->',
  ].join('\n'));
  const says = (kinds, entry, words) => expect(row(fixture(kinds, entry), 'Expired')).toContain(words);
  says(['provider'], {}, 'recorded response, not live');
  says(['web3'], {}, 'simulated on Sepolia, no real transaction (expected 1 USDC, actual 1 USDC)');
  says(['web3'], { web3: { ...extras.web3.web3, mode: 'live', transaction: link } }, `live on Sepolia: [transaction](${link})`);
  says(['ui'], { proof: [{ ...item('screenshot'), url: undefined, private: true }] }, 'Shows screenshot (kept private)');
  says(['web3'], { proof: [], web3: undefined, exception: HASH }, 'Not proven, Council exception: verification');
  says(['bug-fix'], { proof: [item('before')] }, 'Not proven yet: after');
  says(['infra'], { proof: [{ role: 'dry-run', summary: 'Plan' }], afterMerge: 'Owner' }, 'real run added after merge by Owner');
  expect(() => writeTable(fixture(['ui'], { commit: OTHER }))).toThrow('commit');
});

test('record text cannot add rows, columns, markup or markers', () => {
  const hostile = 'a|b\r\n| c \u2028`d` \\| <!-- /axstack-proof --> <img src=x> [e](https://x.test) \u202e&lt;';
  const value = fixture(['no-visible-change'], {
    result: hostile, builtIn: ['src/a|`b.js'], proof: [{ role: 'checks', summary: hostile, url: link }],
  });
  value.ticket.proof[1].name = hostile;
  value.record.ticketDigest = ticketDigest(value.ticket);
  const table = writeTable(value);
  expect(table.split('\n')).toHaveLength(8);
  expect(table.match(/<!--|-->/g)).toHaveLength(4);
  const line = table.split('\n')[4];
  expect(line.match(/\|/g)).toHaveLength(6);
  expect(line).not.toMatch(/[\\\u2028\u202e]|<img/);
  const html = Bun.markdown.html(table);
  expect(html.match(/<tr>/g)).toHaveLength(3);
  expect(html.match(/<td>/g)).toHaveLength(10);
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain('a|b | c `d` \\| &lt;!-- /axstack-proof --&gt; &lt;img src=x&gt; [e](https://x.test) &amp;lt;');
  expect(compareTable({ ...value, body: table })).toBeNull();
});

test('editing the visible table fails the comparison', () => {
  const value = fixture(), table = writeTable(value);
  const compare = body => compareTable({ ...value, body });
  expect(compare(`# Title\n\n${table}\n\nMore`)).toBeNull();
  expect(compare(table.replaceAll('\n', '\r\n'))).toBeNull();
  for (const body of [
    undefined, '', table.replace('410', '200'), table.replace('Email is sent', 'Email was sent'),
    table.replace(/fingerprint=\w+/, `fingerprint=${HASH}`), table.replace(link, `${link}2`),
    `${table}\n\n${table}`, `${table}\n<!--axstack-proof -->`, `text ${table}`, `${table} text`,
    // A second lookalike table was never compared with the record.
    `${table}\n\n${table.split('\n').slice(2, 5).join('\n').replace('410', '200')}`,
  ]) expect(typeof compare(body), body).toBe('string');
  const replaced = structuredClone(value);
  replaced.record.requirements[0].proof[0].sha256 = 'e'.repeat(64);
  expect(typeof compareTable({ ...replaced, body: table })).toBe('string');
  expect(typeof compareTable({ ticket: null, record: null, body: table })).toBe('string');
});

test('only a table that readers see can match the record', () => {
  const value = fixture(), table = writeTable(value), shown = Bun.markdown.html(table);
  const compare = body => compareTable({ ...value, body });
  const edited = table.split('\n').slice(2, 6).join('\n').replace('410', '200');
  const hidden = [`~~~\n${table}\n~~~`, `\`\`\`md\n${table}\n\`\`\``, `~~~\n\n${table}`, `<pre>\n${table}\n</pre>`, `<style>\n${table}\n</style>`,
    `<script>\n${table}\n</script>`,
    `<div title="\n\n${table}`, `<div title='\n\n${table}`, `<textarea>\n\n${table}`, `<title>\n\n${table}`,
    ...['<template>', '<div hidden>', '<div>', '<details>', '<svg>', '<noscript>', '<select>', '<section style="display:none">', '<iframe>'].flatMap(open =>
      [`${open}\n\n${table}`, `${open}\n\n${table}\n\n</${/\w+/.exec(open)[0]}>`])];
  for (const body of hidden) {
    // The rendered copy in a comment once stood in for the hidden table.
    for (const extra of ['', `\n\n<!--\n${shown}\n-->`, `\n\n${edited}`, `\n\n<!--\n${shown}\n-->\n\n${edited.replace('Requirement', 'Requirement<!-- </tr> -->')}`]) {
      expect(typeof compare(`${body}${extra}`), `${body}${extra}`).toBe('string');
    }
  }
  // A definition elsewhere must not change what a cell shows.
  expect(compare(`${table}\n\nSee [the log].\n\n[the log]: https://example.org/log`)).toBeNull();
});

test('no second table with the proof headings is accepted', () => {
  const value = fixture(), table = writeTable(value);
  const compare = body => compareTable({ ...value, body });
  const edited = table.split('\n').slice(2, 6).join('\n').replace('410', '200');
  const names = ['&#82;equirement', 'REQUIREMENT', '**Require**ment', '`Requirement`', '[Requirement](https://example.org)', 'Require\u200bment',
    'Require\u00adment', 'Require\u034fment', 'Require\ufe0fment', 'Require&#8203;ment', '\uff32equirement', 'Requirement<!-- </tr> -->', '<b title="a>b">Requirement</b>',
    'Require<!-->ment<!-- end -->', 'Require<!--->ment<!-- end -->', 'Require<!-- a --!>ment<!-- b -->', 'Require<?a?>ment', 'Require<![CDATA[x]]>ment',
    'Requirement<span hidden>x</span>', 'Requirement<i style="display:none">x</i>', '<em hidden>x</em>Requirement', '<sub></sub>Requirement'];
  const copies = [edited, ...names.map(name => edited.replace('Requirement', name)), edited.replace('Built in', 'Built&nbsp;in'),
    edited.replace('Built in', 'Built<br>in'), edited.replace(/^\|/gm, '| |').replace('| |---', '|---|---'), edited.replace(/\|$/gm, '| &nbsp; |').replace('| &nbsp; |\n| Exp', '|---|\n| Exp'), edited.replace(/^/gm, '> '), edited.replace(/^/gm, '  ').replace('  ', '- '),
    edited.replace('| Requirement', '| Other | b | c | d | e |\n|---|---|---|---|---|\n| Requirement').replace(/\n\|---.*(?=\n\| Exp)/, '')];
  for (const copy of copies) for (const body of [`${copy}\n\n${table}`, `${table}\n\n${copy}`]) expect(compare(body), body).toMatch(/second proof table|HTML table|HTML in a table cell/);
  const html = Bun.markdown.html(edited);
  for (const copy of [html, html.replace(/<\/?t(head|body)>/g, '').replaceAll('th>', 'td>'),
    '<table><tr><th>Requirement<th>Built in<th>Proof<th>Commit<th>Result<tr><td>x<td>x<td>x<td>x<td>200</table>', '<TABLE\n><tr><td>x</td></tr></TABLE>']) {
    expect(compare(`${table}\n\n${copy}`), copy).toMatch(/HTML table/);
  }
  for (const copy of ['<style>table{display:none}</style>', '<script>x</script>', '<LINK rel=stylesheet href=x>']) {
    for (const body of [`${copy}\n\n${table}`, `${table}\n\n${copy}`]) expect(compare(body), body).toMatch(/style or script/);
  }
  for (const copy of [table, '<!-- axstack-proof -->', '<!--/AXSTACK-PROOF -->']) expect(compare(`${table}\n\n${copy}`)).toMatch(/exactly one/);
});

test('ordinary PR text around the table is accepted', () => {
  const value = fixture(), table = writeTable(value);
  const before = `## Problem\n\nAn expired invite still works. See [the ticket](https://example.org/1) and \`a | b\`.\n\n- one\n- two\n\n${''
    }| Requirement | Built in |\n|:-:|--:|\n| **Other** \`x\` | [table](https://example.org "t")<br>![i](https://example.org/i.png "t") ~~a~~ _b_ |\n\n<details>\n<summary>More</summary>\n\nText\n\n</details>\n`;
  const after = `### Limits\n\n> Quoted\n\n| One cell |\n|---|\n| Requirement \\| Built in \\| Proof \\| Commit \\| Result |\n\n${''
    }<img width="400" alt="Screen" src="https://github.com/user-attachments/assets/one">\n![Screen](https://github.com/user-attachments/assets/two)\n\n${''
    }~~~js\nconst a = 1;\n~~~\n\n<!-- axstack-author labs=claude -->\n<!-- axstack-scope: src/** -->\n\nAdded by a bot\n`;
  for (const body of [table, `${table}\n`, `${before}\n${table}`, `${table}\n\n${after}`, `${before}\n${table}\n\n${after}`, `Text\n${table}\nText`]) {
    expect(compareTable({ ...value, body }), body).toBeNull();
    expect(compareTable({ ...value, body: body.replaceAll('\n', '\r\n') })).toBeNull();
  }
});

test('ordinary requirement names and paths never break their own table', () => {
  for (const id of ['constructor', 'hasOwnProperty', '__proto__']) {
    const { ticket, record } = fixture(['ui'], { requirement: id, builtIn: ['Built in UI/a.ts'] });
    ticket.requirementIds[0] = id;
    Object.assign(ticket.proof[1], { requirement: id, name: 'Show one requirement' });
    record.ticketDigest = ticketDigest(ticket);
    expect(check({ ticket, record }), id).toEqual(valid);
    expect(compareTable({ ticket, record, body: writeTable({ ticket, record }) }), id).toBeNull();
    record.requirements[0].proof = [];
    expect(Object.entries(check({ ticket, record }).missing), id).toEqual([[id, ['screenshot']]]);
  }
});

test('links open exactly the recorded address', () => {
  refused(fixture(['ui'], { proof: [{ ...item('screenshot'), url: 'https://example.org:90000/proof' }] }), 'url');
  const url = 'https://example.org/a?x=1&#65;&copy=2&y=~~z~~';
  const value = fixture(['ui', 'web3'], {
    proof: [{ ...item('screenshot'), url }, item('verification')],
    web3: { ...extras.web3.web3, mode: 'live', transaction: url },
  });
  value.ticket.proof[0].laterPr = url;
  value.record.ticketDigest = ticketDigest(value.ticket);
  const hrefs = [...Bun.markdown.html(writeTable(value)).matchAll(/href="([^"]*)"/g)].map(([, href]) => href);
  expect(hrefs).toEqual(Array(3).fill(url.replaceAll('&', '&amp;')));
});

test('bad arguments are errors, never exceptions or a pass', () => {
  const value = fixture();
  for (const input of [undefined, null, 1]) {
    expect(checkRecord(input).errors).not.toEqual([]);
    expect(typeof compareTable(input)).toBe('string');
  }
  for (const kinds of [[['ui']], [{ toString: 'ui' }]]) {
    const { ticket, record } = fixture();
    ticket.proof[1].kinds = kinds;
    refused({ ticket, record: { ...record, ticketDigest: ticketDigest(ticket) } }, 'ticket proof');
  }
  for (const answer of [123, () => { throw Error('boom'); }]) {
    expect(check(value, { base: OTHER, samePatch: answer })).toMatchObject({ errors: [expect.stringContaining('base')], moved: false });
  }
  for (const base of ['not-a-sha', undefined]) refused(value, 'base', { base, samePatch: () => true });
  const { repo, empty, head, unrelated } = repository();
  expect(samePatch(repo, null)).toBe(false);
  const script = `${import.meta.dir}/../../skills/axstack/scripts/proof-record.js`;
  const revisions = JSON.stringify({ oldBase: empty, base: unrelated, head });
  const r = Bun.spawnSync([process.execPath, '-e',
    `const { samePatch } = await import(${JSON.stringify(script)}); console.log(samePatch('', ${revisions}), samePatch('.', ${revisions}))`],
  { cwd: repo, env });
  expect(r.stdout.toString()).toBe('false true\n');
});

function cli(...args) {
  const script = `${import.meta.dir}/../../skills/axstack/scripts/proof-record.js`;
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], { env });
  return { exitCode, out: stdout.toString(), err: stderr.toString() };
}
function save(name, value) {
  const file = `${scratch}/${name}`;
  writeFileSync(file, typeof value === 'object' && !(value instanceof Uint8Array) ? JSON.stringify(value) : value);
  return file;
}

test('the CLI writes, fingerprints and checks one record against a real repository', () => {
  const { repo, empty, first, head, unrelated } = repository();
  const value = fixture(['ui'], {}, { base: empty, head });
  const ticket = save('ticket', value.ticket), record = save('record', value.record);
  const table = cli('table', '--ticket', ticket, '--record', record);
  expect(table).toEqual({ exitCode: 0, out: `${writeTable(value)}\n`, err: '' });
  expect(cli('fingerprint', '--record', record)).toEqual({ exitCode: 0, out: `${fingerprint(value.record)}\n`, err: '' });
  const run = (base, at, file, ...more) => {
    const r = cli('check', '--repo', repo, '--base', base, '--head', at, '--ticket', ticket, '--record', file, ...more);
    return { exitCode: r.exitCode, ...JSON.parse(r.out) };
  };
  const body = save('body', table.out);
  const passed = { ...valid, exitCode: 0, table: 'match', fingerprint: fingerprint(value.record) };
  expect(run(empty, head, record, '--body', body)).toEqual(passed);
  expect(run(unrelated, head, record, '--body', body)).toEqual({ ...passed, moved: true });
  expect(run(empty, head, record)).toEqual({ ...passed, table: 'not compared' });
  expect(run(first, head, record).exitCode).toBe(2);
  expect(run(empty, first, record).exitCode).toBe(2);
  expect(run(empty, head, record, '--body', save('edited', table.out.replace('410', '200')))).toMatchObject({ exitCode: 2, errors: [] });
  const bare = save('bare', fixture(['ui'], { proof: [] }, { base: empty, head }).record);
  expect(run(empty, head, bare)).toMatchObject({ exitCode: 2, missing: { 'expired-invite': ['screenshot'] } });
});

test('the CLI rejects unreadable, non-UTF-8 and unknown input with exit 1', () => {
  const { ticket, record } = fixture();
  const file = save('record', record);
  expect(cli('--help')).toMatchObject({ exitCode: 0, out: expect.stringContaining('--ticket') });
  for (const args of [
    [], ['fingerprint'], ['fingerprint', '--record'], ['fingerprint', '--record', file, '--record', file],
    ['fingerprint', '--record', file, '--ticket', file], ['fingerprint', '--record', `${scratch}/absent`],
    ['fingerprint', '--record', save('latin', Uint8Array.of(0x22, 0xff, 0x22))], ['fingerprint', '--record', save('shape', {})],
    ['table', '--ticket', save('other-ticket', { ...ticket, outcome: 'changed' }), '--record', file],
    ['check', '--repo', scratch, '--base', BASE, '--head', HEAD, '--ticket', save('ticket', ticket), '--record', file],
  ]) expect(cli(...args), args.join(' ')).toMatchObject({ exitCode: 1, out: '', err: expect.stringMatching(/\S/) });
});
