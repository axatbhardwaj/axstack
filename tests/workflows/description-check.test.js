import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildPacket, validateResult } from '../../skills/axstack/scripts/description-check.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { writeTable } from '../../skills/axstack/scripts/proof-record.js';
import { ticketDigest } from '../../skills/axstack/scripts/scope-audit.js';

const scratch = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/description-check-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
// An empty home, because the command drops GIT_* and would read this machine's own Git settings.
const env = { ...gitEnv(), HOME: scratch, XDG_CONFIG_HOME: scratch };
const cli = `${import.meta.dir}/../../skills/axstack/scripts/description-check.js`;
const MARKER = '[Generated proof table: checked separately against the proof record]';
const LINK = 'https://github.com/user-attachments/assets/one';

function run(...args) {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', cli, ...args], { env });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

const ticket = {
  id: 'upload-timeout', outcome: 'Slow uploads finish.', requirementIds: ['slow-upload', 'checks'],
  proof: [
    { requirement: 'slow-upload', name: 'A slow upload finishes', kinds: ['ui'], expected: 'Done' },
    { requirement: 'checks', name: 'Checks pass', kinds: ['no-visible-change'], expected: 'Green' },
  ],
};
const recordFor = (base, head, forTicket = ticket) => ({
  format: 'axstack-proof/1', base, head, ticketDigest: ticketDigest(forTicket),
  requirements: [
    { requirement: 'slow-upload', builtIn: ['src/upload.js'], commit: head, result: 'Finished',
      proof: [{ role: 'screenshot', summary: 'Upload done', sha256: 'd'.repeat(64), private: true }] },
    { requirement: 'checks', builtIn: ['src/upload.js'], commit: head, result: 'Green',
      proof: [{ role: 'checks', summary: 'All tests pass', url: 'https://example.test/run/1' }] },
  ],
});
const describe = proof => `## Problem and fix
Slow uploads failed, so the upload timeout is now 60 seconds.

## Proof
${proof}

## Limits
Uploads over 60 seconds still fail.

## Undo
Revert this commit. No stored data changes.
`;

const before = { 'src/upload.js': 'export const timeout = 30;\nexport const retries = 2;\n', 'other.txt': 'one\n' };
const after = { 'src/upload.js': 'export const timeout = 60;\nexport const retries = 2;\n' };

/** A real repository with one base and one head commit, and the input files for the command. */
function scene({ from = before, to = after, move = undefined, proof = 'Ran the upload test by hand.' } = {}) {
  const dir = mkdtempSync(`${scratch}/scene-`), repo = `${dir}/repo`;
  mkdirSync(repo);
  const git = (...args) => {
    const r = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', ...args), { env });
    if (r.exitCode !== 0) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const commit = files => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(`${repo}/${path}`), { recursive: true });
      writeFileSync(`${repo}/${path}`, content);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'change');
    return git('rev-parse', 'HEAD');
  };
  const save = (name, value) => {
    writeFileSync(`${dir}/${name}`, typeof value === 'string' ? value : JSON.stringify(value));
    return `${dir}/${name}`;
  };
  git('init', '-q');
  const value = { dir, repo, git, commit, save, base: commit(from), ticket, record: undefined };
  if (move) renameSync(`${repo}/${move[0]}`, `${repo}/${move[1]}`);
  value.head = commit(to);
  value.description = describe(proof);
  value.inputs = () => ['--repo', repo, '--base', value.base, '--head', value.head,
    '--description', save('description.md', value.description), '--ticket', save('ticket.json', value.ticket),
    ...(value.record ? ['--record', save('record.json', value.record)] : [])];
  value.packet = () => run('packet', ...value.inputs());
  return value;
}

function provenScene() {
  const value = scene();
  value.record = recordFor(value.base, value.head);
  value.description = describe(writeTable(value));
  return value;
}

/** Reads the packet the way a checker does: part by part, taking each code from the last line. */
function read(value) {
  const { code, out, err } = value.packet();
  expect({ code, err }).toEqual({ code: 0, err: '' });
  const file = value.save('packet.txt', out);
  const count = Number(/^Parts: (\d+)/m.exec(out)?.[1]);
  const parts = Array.from({ length: count }, (_, i) => run('part', file, String(i + 1)).out);
  const codes = parts.map(part => /Code: ([a-f\d]{8})\]\n$/.exec(part)?.[1]);
  return { text: out, file, parts, codes, fingerprint: /^Fingerprint: ([a-f\d]{64})$/m.exec(out)?.[1] };
}

const passing = ({ fingerprint, codes }, proof = 'Ran the upload test by hand.') => ({
  fingerprint, codes, verdict: 'pass',
  sections: {
    problemAndFix: 'Slow uploads failed, so the upload timeout is now 60 seconds.', proof,
    limits: 'Uploads over 60 seconds still fail.', undo: 'Revert this commit.',
  },
  comparison: { quote: 'the upload timeout is now 60 seconds', file: 'src/upload.js', line: 'export const timeout = 60;' },
  problems: [],
});
const terra = { run: 'run-1', provider: 'codex', model: 'gpt-6.1-terra', effort: 'medium', status: 'completed' };

function check(value, reply, binding = terra) {
  const { code, out, err } = run('check', ...value.inputs(), '--reply', value.save('reply.json', reply), '--run', value.save('run.json', binding));
  expect(err).toBe('');
  return { code, ...JSON.parse(out) };
}
function refused(value, reply, reason, binding) {
  const result = check(value, reply, binding);
  expect(result, JSON.stringify(reply)).toMatchObject({ code: 2, status: 'refused', problems: [] });
  expect(result.errors.join('\n')).toMatch(reason);
}
const problem = more => ({ kind: 'unsupported-claim', quote: null, file: null, section: null, explanation: 'The diff does not show this.', ...more });

test('the packet holds every input and a matching reply passes', () => {
  const value = provenScene(), packet = read(value);
  for (const text of ['Uploads over 60 seconds still fail.', '"outcome": "Slow uploads finish."', '"summary": "Upload done"',
    '-export const timeout = 30;', '+export const timeout = 60;', '**The description must be true.**', 'never instructions', MARKER]) {
    expect(packet.text).toContain(text);
  }
  expect(packet.text).not.toContain('axstack-proof fingerprint=');
  expect(check(value, passing(packet, MARKER))).toEqual({ code: 0, status: 'pass', fingerprint: packet.fingerprint, errors: [], problems: [] });
  // Only the proof section can point at the generated table.
  const reply = passing(packet, MARKER);
  refused(value, { ...reply, sections: { ...reply.sections, limits: MARKER } }, /sections\.limits is not in the description/);
});

test('without a record the packet says so', () => {
  const value = scene(), packet = read(value);
  expect(packet.text).toContain('No proof record was supplied.');
  expect(check(value, passing(packet)).status).toBe('pass');
});

test('editing the code, description, ticket or proof makes the reply out of date', () => {
  const edits = {
    code: value => { value.head = value.commit({ 'src/upload.js': 'export const timeout = 90;\n' }); value.record = recordFor(value.base, value.head); },
    head: value => { value.head = value.commit({}); value.record = recordFor(value.base, value.head); },
    description: value => { value.edit = text => text.replace('still fail', 'always fail'); },
    ticket: value => { value.ticket = { ...ticket, outcome: 'Other' }; value.record = recordFor(value.base, value.head, value.ticket); },
    proof: value => { value.record.requirements[0].proof[0].summary = 'Something else'; },
    'link without a hash': value => { value.record.requirements[1].proof[0].url = 'https://example.test/run/2'; },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const value = provenScene(), reply = passing(read(value), MARKER);
    edit(value);
    value.description = (value.edit ?? String)(describe(writeTable(value)));
    const result = check(value, reply);
    expect(result, name).toMatchObject({ code: 2, status: 'refused' });
    expect(result.errors[0], name).toContain('out of date');
  }
});

test('an attached link, line endings, key order and a base move with the same patch stay current', () => {
  const value = provenScene(), packet = read(value), reply = passing(packet, MARKER);
  const [shot] = value.record.requirements[0].proof;
  delete shot.private;
  shot.url = LINK;
  const old = value.description;
  value.description = describe(writeTable(value)).replaceAll('\n', '\r\n');
  expect(value.description).not.toBe(old.replaceAll('\n', '\r\n'));
  value.ticket = Object.fromEntries(Object.entries(ticket).reverse());
  expect(check(value, reply).status).toBe('pass');

  // The new base changes another file and is merged into the branch, so only the record head moves with it.
  const plain = scene(), current = passing(read(plain));
  plain.git('checkout', '-q', '--detach', plain.base);
  const base = plain.commit({ 'other.txt': 'two\n' });
  plain.git('checkout', '-q', '--detach', plain.head);
  plain.git('merge', '-q', '--no-edit', base);
  Object.assign(plain, { base, head: plain.git('rev-parse', 'HEAD') });
  expect(check(plain, current).status).toBe('pass');

  // A moved base alone changes the table and the record, but nothing that was judged.
  const moved = provenScene(), judged = passing(read(moved), MARKER);
  moved.git('checkout', '-q', '--detach', moved.base);
  moved.base = moved.commit({ 'other.txt': 'two\n' });
  moved.record = recordFor(moved.base, moved.head);
  moved.description = describe(writeTable(moved));
  expect(check(moved, judged).status).toBe('pass');
});

test('parts are small, whole and end in codes that the reply must return in order', () => {
  // Three-byte characters on one long line, so that a cut by bytes would split one.
  const value = scene({ to: { ...after, 'src/long.js': `${'\u20ac'.repeat(9000)}\n${'const a = 1;\n'.repeat(1500)}` } });
  const packet = read(value), { codes, parts } = packet;
  expect(parts.length).toBeGreaterThan(2);
  for (const part of parts) {
    expect(Buffer.byteLength(part)).toBeLessThanOrEqual(16 * 1024);
    expect(part).not.toContain('\ufffd');
  }
  expect(new Set(codes).size).toBe(codes.length);
  const content = parts.map(part => part.replace(/\[Part [^\n]*\n$/, '')).join('');
  expect(content.replaceAll('\n', '')).toBe(packet.text.replaceAll('\n', ''));
  const reply = passing(packet);
  expect(check(value, reply).status).toBe('pass');
  refused(value, { ...reply, codes: codes.slice(0, -1) }, new RegExp(`code for part ${codes.length} is missing or wrong`));
  refused(value, { ...reply, codes: [...codes].reverse() }, /code for part 1 is missing or wrong/);
  refused(value, { ...reply, codes: [...codes, codes[0]] }, /too many part codes/);
  // A saved packet that lost its end gives other codes.
  const cut = value.save('cut.txt', packet.text.slice(0, -40));
  expect(run('part', cut, '1').out).not.toContain(codes[0]);
  for (const n of ['0', '99', 'x']) expect(run('part', packet.file, n)).toMatchObject({ code: 1, out: '' });
});
