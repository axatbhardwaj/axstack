import { expect, test } from 'bun:test';
import {
  mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { classify } from '../../src/context-classify.js';
import { FILES, PROFILE, STATE } from '../../src/context-files.js';
import { SOURCE_STATE, decodeJournal, encodeJournal, journalDirectories } from '../../src/context-journal.js';
import { ROLE_DIRS, SOURCE_DIRS } from '../../src/context-layout.js';
import { MANIFEST } from '../../src/context-state.js';
import { hashContent } from '../../src/manifest.js';

const modules = `${PROFILE}/modules`;
const hosts = `${PROFILE}/hosts`;
const core = `${PROFILE}/core.md`;
const legacy = `${PROFILE}/legacy.md`;
const module = `${modules}/ui.md`;
const host = `${hosts}/io.md`;
const { HOME: fixtureHome, TMPDIR: fixtureTmp = '/tmp' } = process.env;
const dir = { mode: 0o700, gid: 1000 };
const file = (text, mode = 0o600) => ({ text, mode, gid: 1000 });
const row = (path, before, after = before) => ({ path, before, after });

function transaction(kind = 'sync') {
  const entries = [
    row(FILES[0][0], file('original'), file('updated')),
    ...FILES.slice(1).map(([path]) => row(path, null)),
    row(MANIFEST, file('manifest')),
  ];
  const directories = new Map([
    ['', dir], ['.claude', dir], ['.claude-alt', null],
    ['.codex', null], ['.codex-alt', null], ['.gemini', null],
    ['.config', dir], ['.config/opencode', null],
    ['.local', dir], ['.local/state', dir],
    ['.local/state/axstack', dir],
    ['.local/state/axstack/context', dir],
  ]);
  if (kind === 'sync') {
    entries.push(
      row(core, file('core', 0o644), file('core')), row(legacy, null),
      row(module, null, file('module')), row(host, null),
      row(SOURCE_STATE, null, file('source state')),
    );
    directories.set('.config/axstack', dir);
    directories.set(PROFILE, dir);
    directories.set(modules, dir);
    directories.set(hosts, null);
    for (const path of ROLE_DIRS) directories.set(`${PROFILE}/${path}`, null);
  }
  return {
    txId: '37c3f940-aa65-4abc-801c-a0d031930eaf', kind, entries,
    dirs: [...directories].map(([path, image]) => row(path, image)),
  };
}

function observe(journal, side) {
  const images = rows =>
    new Map(rows.map(row => [row.path, row[side]]));
  const files = images(journal.entries);
  const dirs = images(journal.dirs);
  const listings = new Map();
  if (journal.kind === 'sync') {
    for (const path of SOURCE_DIRS) {
      if (!dirs.get(path)) continue;
      const names = [...files, ...dirs].filter(([child, image]) =>
        image && child.slice(0, child.lastIndexOf('/')) === path,
      ).map(([child]) => child.slice(path.length + 1));
      listings.set(path, names);
    }
  }
  return { files, dirs, listings };
}

function persisted(journal) {
  const backups = new Map();
  for (const { before, after } of journal.entries) {
    for (const image of [before, after]) {
      if (image) backups.set(hashContent(image.text), image.text);
    }
  }
  return { raw: encodeJournal(fixtureHome, journal), backups };
}

function coldDecode(journal) {
  const { raw, backups } = persisted(journal);
  const readBackup = hash => backups.get(hash) ?? null;
  return decodeJournal(fixtureHome, raw, readBackup);
}

test('classifies before, after and partially applied images', () => {
  const journal = coldDecode(transaction());
  const before = observe(journal, 'before');
  expect(classify(journal, before).state).toBe('before');
  const current = observe(journal, 'after');
  expect(classify(journal, current).state).toBe('after');
  current.files.set(core, file('core', 0o644));
  expect(classify(journal, current).state).toBe('mixed');
});

test('holds on ordinary directory mode drift after cold decode', () => {
  const journal = coldDecode(transaction());
  const current = observe(journal, 'after');
  current.dirs.set(modules, { ...dir, mode: 0o755 });
  expect(classify(journal, current)).toEqual({
    state: 'foreign', foreign: [modules],
  });
});

test('holds when an absent journal image was never observed', () => {
  const journal = coldDecode(transaction());
  const current = observe(journal, 'after');
  const path = FILES[1][0];
  current.files.delete(path);
  expect(classify(journal, current)).toEqual({
    state: 'foreign', foreign: [path],
  });
});

test('holds on an extra module after source state and reload', () => {
  const journal = coldDecode(transaction());
  const current = observe(journal, 'after');
  expect(current.files.get(SOURCE_STATE)).toEqual(file('source state'));
  current.listings.get(modules).push('unmanaged.md');
  expect(classify(journal, current)).toEqual({
    state: 'foreign', foreign: [`${modules}/unmanaged.md`],
  });
});

test('holds when an empty source directory has no listing', () => {
  const planned = transaction();
  planned.dirs.find(entry => entry.path === hosts).after = dir;
  const journal = coldDecode(planned);
  const current = observe(journal, 'after');
  expect(current.listings.get(hosts)).toEqual([]);
  expect(classify(journal, current).state).toBe('after');
  current.listings.delete(hosts);
  expect(classify(journal, current)).toEqual({
    state: 'foreign', foreign: [hosts],
  });
});

test('accepts only separately validated exact source stages', () => {
  const journal = coldDecode(transaction());
  const current = observe(journal, 'after');
  const staged = '.axstack-37c3f940-aa65-4abc-801c-a0d031930eaf';
  const similar = `${staged}-other`;
  current.listings.get(modules).push(staged, similar);
  const stages = new Set([`${modules}/${staged}`]);
  expect(classify(journal, current, stages)).toEqual({
    state: 'foreign', foreign: [`${modules}/${similar}`],
  });
  current.listings.get(modules).pop();
  expect(classify(journal, current, stages).state).toBe('after');
  current.listings.get(PROFILE).push(staged);
  expect(classify(journal, current, stages)).toEqual({
    state: 'foreign', foreign: [`${PROFILE}/${staged}`],
  });
});

test('holds when a listing omits an observed module', () => {
  const journal = coldDecode(transaction());
  const current = observe(journal, 'after');
  current.listings.set(modules, []);
  expect(classify(journal, current)).toEqual({
    state: 'foreign', foreign: [module],
  });
});

test('holds when a listing repeats a managed name', () => {
  const journal = coldDecode(transaction());
  const current = observe(journal, 'after');
  current.listings.get(modules).push('ui.md');
  expect(classify(journal, current)).toEqual({
    state: 'foreign', foreign: [module],
  });
});

test('reports the directory for unsafe listing names', () => {
  const journal = coldDecode(transaction());
  for (const name of ['', '.', '..', 'nested/x.md', 'bad\0name.md']) {
    const current = observe(journal, 'after');
    current.listings.get(modules).push(name);
    expect(classify(journal, current)).toEqual({
      state: 'foreign', foreign: [modules],
    });
  }
});

test('holds when a stage collides with an absent managed file', () => {
  const journal = coldDecode(transaction());
  const current = observe(journal, 'before');
  current.listings.get(modules).push('ui.md');
  const stages = new Set([module]);
  expect(classify(journal, current, stages)).toEqual({
    state: 'foreign', foreign: [module],
  });
});

test('holds when a file is observed under an absent parent', () => {
  const planned = transaction('install');
  const [destination] = FILES[0];
  const output = planned.entries.find(row => row.path === destination);
  const parent = planned.dirs.find(row => row.path === '.claude');
  output.before = null;
  parent.before = null;
  const journal = coldDecode(planned);
  const current = observe(journal, 'after');
  current.dirs.set('.claude', null);
  expect(classify(journal, current)).toEqual({
    state: 'foreign', foreign: [destination],
  });
});

test('rejects missing fixed files or directories', () => {
  for (const path of [...FILES.map(([path]) => path), MANIFEST, core,
    legacy, SOURCE_STATE]) {
    const journal = transaction();
    journal.entries = journal.entries.filter(row => row.path !== path);
    expect(() => encodeJournal(fixtureHome, journal)).toThrow();
  }
  for (const path of ['.config', '.local/state', modules, hosts]) {
    const journal = transaction();
    journal.dirs = journal.dirs.filter(entry => entry.path !== path);
    expect(() => encodeJournal(fixtureHome, journal)).toThrow();
  }
});

test.each([hosts, '.claude-alt'])(
  'requires the leaf directory %s',
  path => {
    const journal = transaction();
    journal.entries = journal.entries.filter(row => row.path !== host);
    expect(() => encodeJournal(fixtureHome, journal)).not.toThrow();
    journal.dirs = journal.dirs.filter(row => row.path !== path);
    expect(() => encodeJournal(fixtureHome, journal))
      .toThrow('unsafe context input');
  },
);

test('requires a HOME image even with no present descendants', () => {
  const journal = transaction('install');
  journal.entries = journal.entries.map(({ path }) => row(path, null));
  journal.dirs = journal.dirs.map(({ path }) =>
    row(path, path ? null : dir),
  );
  expect(() => encodeJournal(fixtureHome, journal)).not.toThrow();
  const root = journal.dirs.find(row => row.path === '');
  root.before = null;
  root.after = null;
  expect(() => encodeJournal(fixtureHome, journal)).toThrow();
});

test('rejects changes to an alias directory image', () => {
  const journal = transaction();
  const alias = journal.dirs.find(row => row.path === '.claude-alt');
  alias.before = dir;
  alias.after = { ...dir, mode: 0o755 };
  expect(() => encodeJournal(fixtureHome, journal)).toThrow();
});

test('requires mode 0700 on the state directory', () => {
  const journal = transaction();
  const state = journal.dirs.find(row => row.path === STATE);
  state.after = { ...dir, mode: 0o755 };
  expect(() => encodeJournal(fixtureHome, journal)).toThrow();
});

test('requires mode 0600 on the manifest', () => {
  const journal = transaction();
  const manifest = journal.entries.find(row => row.path === MANIFEST);
  manifest.after = file('manifest', 0o644);
  expect(() => encodeJournal(fixtureHome, journal)).toThrow();
});

test('rejects unsafe paths, modes and inconsistent parents', () => {
  const changes = [
    journal => journal.entries.push(row(`${modules}/../x.md`, null)),
    journal => journal.entries.push(row(`${modules}/line.md\n`, null)),
    journal => journal.entries.push(journal.entries[0]),
    journal => journal.dirs.push(row('unmanaged', null, dir)),
    journal => {
      journal.dirs.find(entry => entry.path === modules).after = null;
    },
    journal => {
      const directory = journal.dirs.find(row => row.path === modules);
      directory.after = { ...dir, mode: 0o2755 };
    },
    journal => journal.entries[0].before = file('original', 0o666),
    journal => journal.entries[0].after = file('bad\0text'),
    journal => journal.txId = '../writer',
  ];
  for (const change of changes) {
    const journal = transaction();
    change(journal);
    expect(() => encodeJournal(fixtureHome, journal)).toThrow();
  }
});

test('checks durable backup hashes for unchanged file images', () => {
  const { raw, backups } = persisted(transaction());
  const folder = mkdtempSync(`${fixtureTmp}/context-journal-`);
  const pending = `${folder}/pending.json`;
  const decode = () => decodeJournal(
    fixtureHome, readFileSync(pending, 'utf8'),
    hash => readFileSync(`${folder}/${hash}`, 'utf8'),
  );
  const unchanged = `${folder}/${hashContent('manifest')}`;
  try {
    writeFileSync(pending, raw, { mode: 0o600 });
    for (const [hash, text] of backups) {
      writeFileSync(`${folder}/${hash}`, text, { mode: 0o600 });
    }
    const journal = decode();
    const manifest = journal.entries.find(row => row.path === MANIFEST);
    expect(manifest.after).toEqual(file('manifest'));
    expect(Object.isFrozen(manifest.after)).toBe(true);
    expect(Object.isFrozen(journal.dirs)).toBe(true);
    writeFileSync(unchanged, 'modified manifest');
    expect(decode).toThrow();
    unlinkSync(unchanged);
    expect(decode).toThrow();
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('rejects invalid journal text before reading backups', () => {
  const { raw } = persisted(transaction());
  const { checksum, ...data } = JSON.parse(raw);
  const recovered = [];
  const readBackup = hash => recovered.push(hash);
  const incomplete = { ...data, dirs: data.dirs.slice(1) };
  const duplicate = raw.replace(
    '{"version":1', '{"version":0,"version":1',
  );
  const incompleteText = JSON.stringify({
    ...incomplete, checksum: hashContent(incomplete),
  });
  for (const invalid of [
    raw.replace(checksum, '0'.repeat(64)),
    duplicate,
    incompleteText,
  ]) {
    const decode = () =>
      decodeJournal(fixtureHome, invalid, readBackup);
    expect(decode).toThrow();
  }
  const otherHome = `${fixtureHome}/other`;
  expect(() => decodeJournal(otherHome, raw, readBackup)).toThrow();
  expect(recovered).toEqual([]);
});

test('reads legacy sync journals with both role directories absent', () => {
  const { raw, backups } = persisted(transaction());
  const { checksum, ...data } = JSON.parse(raw);
  const [captains, yonkos] = ROLE_DIRS.map((path) => `${PROFILE}/${path}`);
  function decodeWithout(paths) {
    const journal = { ...data, dirs: data.dirs.filter((row) => !paths.includes(row.path)) };
    const text = JSON.stringify({ ...journal, checksum: hashContent(journal) });
    expect(text).not.toContain(checksum);
    return decodeJournal(fixtureHome, text, (hash) => backups.get(hash));
  }
  const legacy = decodeWithout([captains, yonkos]);
  expect(classify(legacy, observe(legacy, 'after')).state).toBe('after');
  expect(() => decodeWithout([captains])).toThrow();
});

test('uses fixed destinations in every render transaction', () => {
  for (const kind of ['install', 'uninstall', 'restore', 'sync']) {
    const journal = coldDecode(transaction(kind));
    const dirs = journal.dirs.map(row => row.path).sort();
    expect(dirs).toEqual(journalDirectories(kind));
    const current = observe(journal, 'after');
    expect(classify(journal, current)).toEqual({
      state: 'after', foreign: [],
    });
  }
});
