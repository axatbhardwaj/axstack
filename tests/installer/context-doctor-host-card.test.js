import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { runContext } from '../../src/context.js';
import { contextFiles } from '../../src/context-files.js';
import { hostCardReport, localHostname } from '../../src/context-hosts.js';
import { makeTempRoot } from './helpers.js';

const cli = `${import.meta.dir}/../../bin/axstack.js`;
const profile = '.config/axstack/context';
const hosts = `${profile}/hosts`;
const state = '.local/state/axstack/context';
const card = host => `---\nhost: ${host}\nrole: worker\nsummary: ${host} box\n---\n- Verify ${host}.\n`;
let home;
const put = (file, text) => writeFileSync(`${home}/${file}`, text, { mode: 0o600 });
// The CLI exit rule, because doctor exits 0 only without gaps.
const exit = result => (result.gaps.length ? 2 : 0);

beforeEach(() => {
  home = makeTempRoot();
  mkdirSync(`${home}/${profile}`, { recursive: true });
  put(`${profile}/core.md`, 'Core rule.\n');
});
afterEach(() => {
  if (!existsSync(home)) return;
  chmodSync(home, 0o700);
  rmSync(home, { recursive: true, force: true });
});

function seed(names) {
  mkdirSync(`${home}/${hosts}`);
  for (const name of names) put(`${hosts}/${name}.md`, card(name));
}

// Every doctor return path, so that no exit can drop or misreport hostCard.
const cases = [
  { name: 'valid local card', hostCard: 'present', action: 'current', exit: 0 },
  { name: 'no hosts/ directory', seed: null, hostCard: 'absent', action: 'current', exit: 0 },
  { name: 'unsafe home', after: () => chmodSync(home, 0o775), hostCard: 'unreadable' },
  { name: 'unsafe home path', home: () => `${home}/.claude-alt`, hostCard: 'unreadable' },
  { name: 'busy writer lock', after: () => mkdirSync(`${home}/${state}/writer`, { mode: 0o700 }),
    hostCard: 'present' },
  { name: 'corrupt manifest', after: () => put(`${state}/manifest.json`, '{not json'),
    hostCard: 'present' },
  { name: 'invalid remote card', after: () => put(`${hosts}/vps.md`, 'no front matter\n'),
    hostCard: 'present' },
  { name: 'invalid local card', after: () => put(`${hosts}/io.md`, card('other')),
    hostCard: 'missing' },
  { name: 'unsafe hosts/ directory', after: () => chmodSync(`${home}/${hosts}`, 0o775),
    hostCard: 'unreadable' },
  { name: 'symlinked hosts/', after: () => {
    renameSync(`${home}/${hosts}`, `${home}/hosts-real`);
    symlinkSync(`${home}/hosts-real`, `${home}/${hosts}`);
  }, hostCard: 'unreadable' },
  { name: 'symlinked local card', after: () => {
    renameSync(`${home}/${hosts}/io.md`, `${home}/io-real.md`);
    symlinkSync(`${home}/io-real.md`, `${home}/${hosts}/io.md`);
  }, hostCard: 'unreadable' },
  { name: 'empty hosts/ directory', seed: [], hostCard: 'missing' },
  { name: 'no card for this hostname', hostname: 'lab', hostCard: 'missing' },
  { name: 'invalid hostname', hostname: 'IO!', hostCard: 'missing' },
  { name: 'unknown hostname', hostname: null, hostCard: 'missing' },
];

for (const item of cases) {
  test(`doctor reports hostCard on every path: ${item.name}`, () => {
    const hostname = item.hostname === undefined ? 'io' : item.hostname;
    if (item.seed !== null) seed(item.seed ?? ['io', 'vps']);
    expect(runContext(home, 'install', true, undefined, hostname).action).toBe('applied');
    item.after?.();
    const result = runContext(item.home?.() ?? home, 'doctor', false, undefined, hostname);
    expect(result.hostCard).toBe(item.hostCard);
    expect(result.action).toBe(item.action ?? 'held');
    expect(exit(result)).toBe(item.exit ?? 2);
    const reported = result.gaps.filter(gap => gap.startsWith('Host card'));
    expect(reported).toEqual(['missing', 'unreadable'].includes(item.hostCard)
      ? [`Host card ${item.hostCard}`] : []);
  });
}

// Doctor calls the hook after its first card read and after planning, so a race can be injected.
const races = [
  { name: 'card removed after the first read', phase: 'hostCard', change: () =>
    rmSync(`${home}/${hosts}/io.md`), hostCard: 'missing' },
  { name: 'card removed and restored around planning', phase: 'hostCard', change: () =>
    renameSync(`${home}/${hosts}/io.md`, `${home}/io-saved.md`),
  restore: () => renameSync(`${home}/io-saved.md`, `${home}/${hosts}/io.md`), hostCard: 'present' },
  { name: 'card replaced after the first read', phase: 'hostCard', change: () =>
    put(`${hosts}/io.md`, card('io').replace('io box', 'io desk')), hostCard: 'present' },
  { name: 'card removed after planning', phase: 'plan', change: () =>
    rmSync(`${home}/${hosts}/io.md`), hostCard: 'missing' },
];

for (const race of races) {
  test(`doctor holds when the host card changes during doctor: ${race.name}`, () => {
    seed([]);
    expect(runContext(home, 'install', true, undefined, 'io').action).toBe('applied');
    put(`${hosts}/io.md`, card('io'));
    const result = runContext(home, 'doctor', false, phase => {
      if (phase === race.phase) race.change();
      if (phase === 'plan') race.restore?.();
    }, 'io');
    expect(result).toMatchObject({ action: 'held', hostCard: race.hostCard });
    expect(result.gaps).toContain('Host card changed during doctor');
    expect(exit(result)).toBe(2);
  });
}

test('install and uninstall never report hostCard', () => {
  seed(['io']);
  expect(runContext(home, 'install', false, undefined, 'io')).not.toHaveProperty('hostCard');
  expect(runContext(home, 'uninstall', false, undefined, 'io')).not.toHaveProperty('hostCard');
});

test('hostCardReport never throws and reads failure as unreadable', () => {
  expect(hostCardReport(null, 'io')).toBe('unreadable');
  expect(hostCardReport({ inspect: () => { throw new Error('boom'); } }, 'io')).toBe('unreadable');
  expect(hostCardReport(contextFiles(home), 'io')).toBe('absent');
  seed(['io']);
  expect(hostCardReport(contextFiles(home), 'io')).toBe('present');
  expect(hostCardReport(contextFiles(home), undefined)).toBe('missing');
  writeFileSync(`${home}/${hosts}/io.md`, Buffer.from([0xff, 0xfe]));
  expect(hostCardReport(contextFiles(home), 'io')).toBe('unreadable');
  put(`${hosts}/io.md`, `${card('io')}<!-- axstack:end -->\n`);
  expect(hostCardReport(contextFiles(home), 'io')).toBe('missing');
});

test('the doctor CLI prints hostCard with the kernel hostname', () => {
  const hostname = localHostname();
  const doctor = () => {
    const result = Bun.spawnSync([process.execPath, cli, 'context', 'doctor', '--json'], {
      env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    });
    return { code: result.exitCode, json: JSON.parse(result.stdout.toString()) };
  };
  expect(runContext(home, 'install', true).action).toBe('applied');
  expect(doctor()).toMatchObject({ code: 0, json: { action: 'current', hostCard: 'absent' } });
  seed(hostname ? [hostname] : []);
  expect(runContext(home, 'install', true).action).toBe('applied');
  expect(doctor()).toMatchObject(hostname
    ? { code: 0, json: { action: 'current', hostCard: 'present' } }
    : { code: 2, json: { action: 'held', hostCard: 'missing' } });
});

// Structural guard, because a doctor return outside the builder would drop hostCard.
test('every doctor return in src/context.js goes through the hostCard builder', () => {
  const source = readFileSync(`${import.meta.dir}/../../src/context.js`, 'utf8');
  const start = source.indexOf('export function runContext(');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  const returns = body.match(/\breturn\b[^;]*;/g) ?? [];
  expect(returns).toHaveLength(2);
  expect(body).toContain("if (verb !== 'doctor') return planContext(");
  expect(returns.filter(line => !line.includes('withHostCard(')))
    .toEqual([expect.stringMatching(/^return planContext\(/)]);
  // planContext stays private and runs only from runContext, so doctor has no other exit.
  expect(source).not.toMatch(/export[^\n]*planContext/);
  expect(source.match(/\bplanContext\(/g)).toHaveLength(3);
  expect(source.match(/\bwithHostCard\(/g)).toHaveLength(2);
});
