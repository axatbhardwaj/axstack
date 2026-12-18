import { beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { runContext } from '../../src/context.js';
import { localHostname, parseHostCard, parseHostname } from '../../src/context-hosts.js';
import { makeTempRoot } from './helpers.js';

const profile = '.config/axstack/context';
const hosts = `${profile}/hosts`;
const modules = `${profile}/modules`;
const outputs = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.gemini/GEMINI.md'];
const core = 'Core rule.\n';
const design = '---\nwhen: Design a bridge\n---\nPrinciples';
const index = [
  '## On-demand modules',
  'Read only matching files when their triggers apply, because unrelated modules are optional.',
  'Hold if a necessary check is missing, because no module or omission grants authority.',
  `- Design a bridge → \`~/${modules}/design.md\``,
].join('\n');
const confirm = 'Declared only; confirm live state with `axstack fleet view --task <class> --json`' +
  ' before routing, because declared facts can be stale.';
const card = (host, fields = {}) => {
  const values = {
    host, role: 'worker', summary: `${host} box, 8 CPU`,
    accepts: 'browser-test, android-emulator', denies: 'teams-read, heavy-cpu', ...fields,
  };
  const lines = Object.entries(values).filter(([, value]) => value !== null)
    .map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join('\n')}\n---\n- Verify ${host} before unattended use.\n`;
};
let home;
const put = (file, text) => writeFileSync(`${home}/${file}`, text);
const read = file => readFileSync(`${home}/${file}`, 'utf8');
const run = (verb, hostname) => runContext(home, verb, verb !== 'doctor', undefined, hostname);

beforeEach(() => {
  home = makeTempRoot();
  mkdirSync(`${home}/${profile}`, { recursive: true });
  put(`${profile}/core.md`, core);
});

function seedHosts(names) {
  mkdirSync(`${home}/${hosts}`);
  for (const name of names) put(`${hosts}/${name}.md`, card(name));
}

test('characterization: without hosts/ the render is unchanged by the hostname', () => {
  const block = body => `<!-- axstack-context:begin v1 -->\n${body}<!-- axstack-context:end -->\n`;
  expect(run('install', 'io').action).toBe('applied');
  for (const file of outputs) expect(read(file)).toBe(block(core));
  mkdirSync(`${home}/${modules}`);
  put(`${modules}/design.md`, design);
  expect(run('install', 'io').action).toBe('applied');
  for (const file of outputs) expect(read(file)).toBe(block(`${core}\n${index}\n`));
  expect(run('doctor', 'io').action).toBe('current');
});

test('doctor reports an absent hosts/ directory without a gap', () => {
  expect(run('install', 'io').action).toBe('applied');
  expect(run('doctor', 'io')).toMatchObject({ action: 'current', gaps: [], hostCard: 'absent' });
});

test('local card renders This host and the fleet index in host order', () => {
  mkdirSync(`${home}/${modules}`);
  put(`${modules}/design.md`, design);
  seedHosts(['vps', 'io-lab', 'io']);
  expect(run('install', 'io').action).toBe('applied');
  const fleet = ['io', 'io-lab', 'vps'].map(host => `- ${host}: worker, ${host} box, 8 CPU; ` +
    'accepts browser-test, android-emulator; denies teams-read, heavy-cpu');
  const expected = [
    `${core}\n${index}\n`,
    '## This host', confirm, '', 'io · worker · io box, 8 CPU',
    'Accepts (declared): browser-test, android-emulator',
    'Denies (declared): teams-read, heavy-cpu',
    '- Verify io before unattended use.', '',
    '## Fleet hosts (declared)', ...fleet, '',
  ].join('\n');
  for (const file of outputs) {
    expect(read(file)).toBe(`<!-- axstack-context:begin v1 -->\n${expected}<!-- axstack-context:end -->\n`);
  }
  expect(run('doctor', 'io')).toMatchObject({ action: 'current', gaps: [], hostCard: 'present' });
  expect(run('install', 'io').action).toBe('unchanged');
  expect(run('doctor', 'vps').destinations.map(row => row.status)).toEqual(Array(4).fill('outdated'));
});

test('missing local card renders unknown and doctor holds with a gap', () => {
  seedHosts(['io', 'vps']);
  expect(run('install', 'ghost').action).toBe('applied');
  const text = read('.codex/AGENTS.md');
  expect(text).toContain(`## This host\n${confirm}\n\nThis host: unknown (no hosts/ghost.md).\n`);
  expect(text).toContain('## Fleet hosts (declared)\n- io: ');
  expect(text.split(confirm).length - 1).toBe(1);
  const result = run('doctor', 'ghost');
  expect(result.hostCard).toBe('missing');
  expect(result.gaps.length).toBeGreaterThan(0);
  expect(result.action).toBe('held');
  expect(run('doctor', 'io')).toMatchObject({ hostCard: 'present' });
});

test('an empty hosts/ directory still reports a missing local card', () => {
  seedHosts([]);
  expect(run('install', 'io').action).toBe('applied');
  expect(read('.codex/AGENTS.md')).toContain('This host: unknown (no hosts/io.md).');
  expect(run('doctor', 'io')).toMatchObject({ action: 'held', hostCard: 'missing' });
});

test('parseHostCard returns the shared shape', () => {
  const text = card('iosatellite', { accepts: null });
  expect(parseHostCard('iosatellite.md', text)).toMatchObject({
    host: 'iosatellite', role: 'worker', summary: 'iosatellite box, 8 CPU',
    accepts: [], denies: ['teams-read', 'heavy-cpu'],
    body: '- Verify iosatellite before unattended use.\n',
  });
  expect(parseHostCard('iosatellite.md', text).hash).toMatch(/^[0-9a-f]{64}$/);
});

const invalid = [
  card('other'), card('io', { surprise: 'x' }), card('io', { accepts: 'teams-read' }),
  card('io', { accepts: 'laser' }), card('io', { denies: 'gpu, gpu' }),
  card('io', { accepts: 'gpu,' }), card('io', { role: null }), card('io', { summary: null }),
  card('io', { summary: 'x\x1by' }), card('io', { role: ' ' }),
  card('io').replace('role: worker', 'role: worker\nrole: lead'),
  card('io').replace(/---\n- Verify.*\n$/, '---\n  \n'),
  card('io').replace('- Verify', 'x\x07'), 'no front matter\n',
];
// The safe read path rejects Axstack markers, so the pure parser need not.
const marked = card('io').replace('- Verify', '<!-- axstack:end -->');

test('invalid cards hold install and doctor before writing', () => {
  for (const text of invalid) {
    expect(() => parseHostCard('io.md', text)).toThrow();
  }
  seedHosts(['vps']);
  for (const text of [...invalid, marked]) {
    put(`${hosts}/io.md`, text);
    expect(run('install', 'io').action).toBe('held');
    expect(run('doctor', 'io').action).toBe('held');
  }
  expect(readdirSync(home)).toEqual(['.config']);
});

test('linked cards, linked hosts/ and bad file names hold', () => {
  seedHosts(['io']);
  const path = `${hosts}/io.md`;
  linkSync(`${home}/${path}`, `${home}/copy`);
  expect(run('install', 'io').action).toBe('held');
  renameSync(`${home}/${path}`, `${home}/original`);
  symlinkSync(`${home}/original`, `${home}/${path}`);
  expect(run('install', 'io').action).toBe('held');
  renameSync(`${home}/${path}`, `${home}/link`);
  for (const name of ['IO', 'io_lab', '-io']) {
    put(`${hosts}/${name}.md`, card(name));
    expect(run('install', 'io').action).toBe('held');
    renameSync(`${home}/${hosts}/${name}.md`, `${home}/${name}`);
  }
  renameSync(`${home}/${hosts}`, `${home}/hosts-old`);
  symlinkSync(`${home}/hosts-old`, `${home}/${hosts}`);
  expect(run('install', 'io').action).toBe('held');
  expect(readdirSync(home).sort()).toEqual(['-io', '.config', 'IO', 'copy', 'hosts-old', 'io_lab', 'link', 'original']);
});

test('a large fleet index still respects the Antigravity cap', () => {
  mkdirSync(`${home}/${hosts}`);
  const summary = 'x'.repeat(800);
  for (let index = 0; index < 32; index += 1) {
    put(`${hosts}/h${index}.md`, card(`h${index}`, { summary }));
  }
  const result = run('install', 'h0');
  expect(result.action).toBe('held');
  expect(result.gaps).toContain('.gemini/GEMINI.md exceeds 24000 bytes');
  expect(readdirSync(home)).toEqual(['.config']);
  for (let index = 8; index < 32; index += 1) put(`${hosts}/h${index}.md`, card(`h${index}`));
  expect(run('install', 'h0').action).toBe('applied');
});

for (const fault of ['edit', 'add', 'create']) {
  test(`a host card change during install rolls back (${fault})`, () => {
    if (fault !== 'create') seedHosts(['io', 'vps']);
    const result = runContext(home, 'install', true, path => {
      if (path !== outputs[0]) return;
      if (fault === 'edit') put(`${hosts}/io.md`, card('io', { accepts: 'gpu', denies: null }));
      if (fault === 'add') put(`${hosts}/lab.md`, card('lab'));
      if (fault === 'create') {
        mkdirSync(`${home}/${hosts}`);
        put(`${hosts}/io.md`, card('io'));
      }
    }, 'io');
    expect(result.action).toBe('held');
    expect(readdirSync(`${home}/.claude`)).not.toContain('CLAUDE.md');
  });
}

test('an invalid hostname renders a generic unknown host and recovery still works', () => {
  seedHosts(['io']);
  const hostname = 'x<!-- axstack-context:end -->';
  expect(run('install', hostname).action).toBe('applied');
  for (const file of outputs) {
    expect(read(file)).toContain('This host: unknown (hostname is not a valid card name).');
    expect(read(file)).not.toContain(hostname);
  }
  expect(run('doctor', hostname).hostCard).toBe('missing');
  expect(run('uninstall', hostname).action).toBe('applied');
});

test('card names allow at most 63 characters', () => {
  const long = `a${'b'.repeat(62)}`;
  expect(() => parseHostCard(`${long}.md`, card(long))).not.toThrow();
  expect(() => parseHostCard(`${long}c.md`, card(`${long}c`))).toThrow();
  seedHosts([`${long}c`]);
  expect(run('install', 'io').action).toBe('held');
});

test('hostnames keep surrounding whitespace so they never match a card', () => {
  expect(parseHostname('io\n')).toBe('io');
  expect(parseHostname(' io \n')).toBe(null);
  expect(parseHostname('io\t\n')).toBe(null);
  seedHosts(['io']);
  for (const hostname of [' io ', 'io\t']) {
    expect(run('install', hostname).action).not.toBe('held');
    expect(read(outputs[0])).toContain('This host: unknown (hostname is not a valid card name).');
    expect(run('doctor', hostname).hostCard).toBe('missing');
  }
});

test('hostname acquisition never throws and rejects failed or malformed output', () => {
  const failing = () => { throw new Error('ENOENT'); };
  expect(localHostname(failing, () => { throw new Error('ENOENT'); })).toBe(null);
  expect(localHostname(failing, () => ({ exitCode: 1, stdout: Buffer.from('io\n') }))).toBe(null);
  expect(localHostname(failing, () => ({ exitCode: 0, stdout: Buffer.from('io\n') }))).toBe('io');
  expect(localHostname(() => ' io \n', failing)).toBe(null);
  for (const raw of ['io\n\n', 'io\r\n', '']) expect(parseHostname(raw)).not.toBe('io');
});

test('an unknown hostname renders the generic line and doctor reports missing', () => {
  seedHosts(['io']);
  expect(runContext(home, 'install', true, undefined, null).action).not.toBe('held');
  const text = read(outputs[0]);
  expect(text).toContain('This host: unknown (hostname is not a valid card name).');
  expect(text.split(confirm).length - 1).toBe(1);
  expect(runContext(home, 'doctor', false, undefined, null).hostCard).toBe('missing');
});

test('doctor reports the local card even when another card is invalid', () => {
  seedHosts(['io', 'vps']);
  expect(run('install', 'io').action).toBe('applied');
  put(`${hosts}/vps.md`, card('vps', { accepts: 'flying' }));
  const valid = run('doctor', 'io');
  expect(valid.action).toBe('held');
  expect(valid.hostCard).toBe('present');
  put(`${hosts}/io.md`, card('other'));
  const mismatched = run('doctor', 'io');
  expect(mismatched.action).toBe('held');
  expect(mismatched.hostCard).toBe('missing');
});

test('doctor reports hostCard when hosts/ is unsafe or the manifest is corrupt', () => {
  seedHosts(['io']);
  expect(run('install', 'io').action).toBe('applied');
  writeFileSync(`${home}/.local/state/axstack/context/manifest.json`, '{"corrupt":');
  const corrupt = run('doctor', 'io');
  expect(corrupt.action).toBe('held');
  expect(corrupt.hostCard).toBe('present');
  rmSync(`${home}/.local/state/axstack/context/manifest.json`);
  chmodSync(`${home}/${hosts}`, 0o775);
  const unsafe = run('doctor', 'io');
  expect(unsafe.action).toBe('held');
  expect(unsafe.hostCard).toBe('missing');
});
