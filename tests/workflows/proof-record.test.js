import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import {
  PROOF_ROLES, checkRecord, fingerprint, samePatch, writeTable,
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

test('extra provider or web3 proof needs its details as well', () => {
  for (const [role, key] of [['provider-response', 'provider'], ['verification', 'web3']]) {
    const more = details => fixture(['ui'], { proof: [item('screenshot'), item(role)], ...details });
    refused(more(), `needs ${key} details`);
    expect(check(more(extras[key]))).toEqual(valid);
    expect(row(more(extras[key]), 'Expired')).toMatch(/not live|no real transaction/);
  }
});

test('different paths never look the same in the table', () => {
  const shown = path => row(fixture(['ui'], { builtIn: [path] }), 'Expired').split(' | ')[1];
  expect(shown('Invite UI.ts')).toBe('Invite UI.ts');
  const paths = ['Invite UI.ts', 'Invite  UI.ts', 'Invite   UI.ts', 'Invite\u00a0UI.ts', 'Invite\tUI.ts', 'Invite\nUI.ts', 'Invite\u200bUI.ts', 'Invite\u034fUI.ts', 'Invite\u2800UI.ts',
    ' Invite UI.ts', 'Invite UI.ts ', 'InviteUI.ts', 'Invite\u{20}UI.ts', 'Invite%20UI.ts'];
  expect(new Set(paths.map(shown)).size).toBe(paths.length - 1); // The escaped and the plain space are one JavaScript string.
  expect(Bun.markdown.html(`x ${shown('Invite  UI.ts')}`)).toContain('Invite \\u{20}UI.ts');
});

test('attachments need a fingerprint and exactly one way to inspect them', () => {
  const shot = more => fixture(['ui'], { proof: [{ ...item('screenshot'), ...more }] });
  expect(check(shot({ url: undefined, private: true }))).toEqual(valid);
  refused(shot({ sha256: undefined }), 'sha256');
  refused(shot({ url: undefined }), 'url or private');
  refused(shot({ private: true }), 'url or private');
  for (const url of ['http://github.com/a', 'https://user@github.com/a', 'https://2130706433/p', 'https://0x7f.1/p', 'https://1.2.3/p', 'https://010.0.0.1/', 'https://', 'https:///a', 'https://a b/', 'https://example.org:x/', 'https://example.org:99999/', 'https://github.com/a) | x', 'https://github.com/a|b', 'https://github.com/a[1]', 'https://github.com/a"b', 'https://github.com/<a>', 'https://github.com/a\\b', 'https://github.com/`a`', 'https://github.com/a\n'])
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
  for (const result of [' ', '\u200b', '\u034f', '\ufe0f', '\u3164', '\uffa0', '\u2800', '\u{1d159}', '-', '\ud800']) refused(fixture(['ui'], { result }), 'result');
  expect(check(fixture(['ui'], { result: 'A\ufe0f' }))).toEqual(valid);
  for (const bad of [null, 1, [], {}, { requirements: [null] }]) {
    expect(check({ ticket, record: bad }).errors).not.toEqual([]);
    expect(check({ ticket: bad, record }).errors).not.toEqual([]);
  }
});

test('a list with a hole is refused everywhere', () => {
  const holes = {
    requirements: ({ record }) => { record.requirements = Array(1); },
    'builtIn, with an inherited path': ({ record }) => { record.requirements[0].builtIn = Object.setPrototypeOf(Array(1), ['src/a.js']); },
    'one of the requirements': ({ record }) => { record.requirements.length = 2; },
    builtIn: ({ record }) => { record.requirements[0].builtIn = Array(1); },
    'proof items': ({ record }) => { record.requirements[0].proof.length = 2; },
    kinds: ({ ticket }) => { ticket.proof[0].kinds.length = 2; },
    'ticket proof': ({ ticket }) => { ticket.proof = Array(1); },
    requirementIds: ({ ticket }) => { ticket.requirementIds = Array(1); },
  };
  for (const [name, cut] of Object.entries(holes)) {
    const value = fixture();
    cut(value);
    value.record.ticketDigest = ticketDigest(value.ticket);
    expect(check(value).errors.join(), name).toMatch(/missing or invalid/);
    expect(() => writeTable(value), name).toThrow(/missing or invalid/);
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
  return { repo, git, commit, root, empty, first, head, unrelated };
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

test('missing history never counts as an unchanged PR', () => {
  const { repo, git, commit, root } = repository();
  git('checkout', '-qb', 'work', root);
  const landed = commit('landed', 'a\n');
  commit('second', 'b\n');
  commit('third', 'c\n');
  git('checkout', '-qb', 'candidate', root);
  git('merge', '-q', '--no-ff', '-m', 'all', 'work');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'target', root);
  git('merge', '-q', '--no-ff', '-m', 'part', landed);
  const base = git('rev-parse', 'HEAD');
  git('branch', '-qD', 'work');
  const shallow = `${repo}-shallow`;
  git('clone', '-q', '--depth=2', '--no-single-branch', `file://${repo}`, shallow);
  for (const where of [repo, shallow]) expect(samePatch(where, { oldBase: root, base, head }), where).toBe(false);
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
  expect(() => writeTable(fixture(['bug-fix'], { proof: [item('before')] }))).toThrow('expired-invite is not proven yet: after');
  expect(() => writeTable(fixture(['ui'], { proof: [] }))).toThrow('expired-invite is not proven yet: screenshot');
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
});

test('ordinary requirement names and paths never break their own table', () => {
  for (const id of ['constructor', 'hasOwnProperty', '__proto__']) {
    const { ticket, record } = fixture(['ui'], { requirement: id, builtIn: ['Built in UI/a.ts'] });
    ticket.requirementIds[0] = id;
    Object.assign(ticket.proof[1], { requirement: id, name: 'Show one requirement' });
    record.ticketDigest = ticketDigest(ticket);
    expect(check({ ticket, record }), id).toEqual(valid);
    expect(writeTable({ ticket, record }), id).toContain('| Show one requirement | Built in UI/a.ts |');
    record.requirements[0].proof = [];
    expect(Object.entries(check({ ticket, record }).missing), id).toEqual([[id, ['screenshot']]]);
  }
});

test('links open exactly the recorded address', () => {
  refused(fixture(['ui'], { proof: [{ ...item('screenshot'), url: 'https://example.org:90000/proof' }] }), 'url');
  for (const url of ['https://example.org/a!b?x=1&#65;&copy=2&y=~~z~~!', 'https://ci.example.org/runs?$top=1&$skip=2', 'https://example.org/proof/v1(2).png',
    "https://example.org/a_b_c*d*'e';f=1&g=@(h", 'https://example.org/x?y=)z',
    'https://ci/build/42', 'https://ci:8443/build/42', 'https://example.org./a', 'HTTPS://Example.org/A', 'https://10.0.0.1/a', 'https://a_b.example.org/', 'https://example.org']) {
    const value = fixture(['ui', 'web3'], {
      proof: [{ ...item('screenshot'), url }, item('verification')],
      web3: { ...extras.web3.web3, mode: 'live', transaction: url },
    });
    value.ticket.proof[0].laterPr = url;
    value.record.ticketDigest = ticketDigest(value.ticket);
    const hrefs = [...Bun.markdown.html(writeTable(value)).matchAll(/href="([^"]*)"/g)].map(([, href]) => href);
    expect(hrefs.map(href => href.replaceAll('&#x27;', "'")), url).toEqual(Array(3).fill(url.replaceAll('&', '&amp;')));
  }
});

test('bad arguments are errors, never exceptions or a pass', () => {
  const value = fixture();
  for (const input of [undefined, null, 1]) {
    expect(checkRecord(input).errors).not.toEqual([]);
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
  const run = (base, at, file) => {
    const r = cli('check', '--repo', repo, '--base', base, '--head', at, '--ticket', ticket, '--record', file);
    return { exitCode: r.exitCode, ...JSON.parse(r.out) };
  };
  const passed = { ...valid, exitCode: 0, fingerprint: fingerprint(value.record) };
  expect(run(empty, head, record)).toEqual(passed);
  expect(run(unrelated, head, record)).toEqual({ ...passed, moved: true });
  expect(run(first, head, record).exitCode).toBe(2);
  expect(run(empty, first, record).exitCode).toBe(2);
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
