import { expect, test } from 'bun:test';
import { readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { reasonOf, requires } from './prose-contract.js';

// Synthetic fixtures only, run through the real CLI.
const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/ready-idle.js`;
const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/ready-idle-`);
const NOW = '2026-12-18T10:00:00Z';
const FRESH = '2026-12-18T09:58:00Z';
const TERMS = ['snapshot', 'children', 'merged', 'ready-idle'];
// The T3 task statuses that count as running, pinned here: launch-check.js ACTIVE and the
// review-manager t3_thread_list status filter use the same set.
const ACTIVE = ['preparing', 'queued', 'starting', 'running', 'waiting'];
const STOPPED = ['idle', 'completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'];
const BUSY_ROLES = ['author', 'reviewer', 'council'];
// Private-looking strings that must never reach the output.
const SECRET = 'private thread text: rotate the vault key';

// The shared ticketId grammar, spelled out here so that the CLI is checked against it, not against itself.
const ID = '[A-Za-z0-9][A-Za-z0-9.-]{0,63}';
const LINE = new RegExp(`^READY-IDLE (none|unknown|${ID}( ${ID})*)\\n$`);

let seq = 0;
const save = (value) => {
  const path = `${dir}/f${seq++}.json`;
  writeFileSync(path, typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value));
  return path;
};
const map = (tickets) => ({ acceptedRevision: 'first', tickets: tickets.map(([id, dependencies = []]) => ({ id, dependencies })) });
const child = (ticket, role = 'author', status = 'running', extra = {}) =>
  ({ ticket, role, status, run: 'run-1', title: SECRET, ...extra });
const kids = (children, capturedAt = FRESH) => ({ format: 'axstack-children/1', capturedAt, children });
const merged = (tickets) => ({ format: 'axstack-merged/1', tickets });

function run({ m, c = kids([]), done = merged([]), now = NOW, json = false, extra = [] }) {
  const args = ['list', '--map', save(m), '--children', save(c), '--merged', save(done)];
  if (now !== null) args.push('--now', now);
  if (json) args.push('--json');
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args, ...extra], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  const out = r.stdout.toString();
  let parsed = null;
  try { parsed = JSON.parse(out); } catch { parsed = null; }
  // Output-shape invariant: invalid input prints nothing; any other text line is one READY-IDLE line of grammar ids.
  if (r.exitCode === 1) expect(out).toBe('');
  else if (!json) expect([out, LINE.test(out)]).toEqual([out, true]);
  return { code: r.exitCode, out, err: r.stderr.toString(), json: parsed };
}
const both = (opts) => [run(opts), run({ ...opts, json: true })];
const state = (res, name) => res.json?.terms?.find((t) => t.term === name)?.state;
// A is merged; B depends on A; C depends on unmerged D.
const AB = map([['A'], ['B', ['A']], ['C', ['D']], ['D']]);

test('a ticket whose dependency merged and has no running child is listed', () => {
  const [text, json] = both({ m: AB, done: merged(['A']) });
  expect(text.out).toBe('READY-IDLE B D\n');
  expect(text.code).toBe(2);
  expect(json.code).toBe(2);
  expect(json.json.readyIdle).toEqual(['B', 'D']);
  expect(state(json, 'ready-idle')).toBe('fail');
});

test('busy, blocked and merged tickets are not listed', () => {
  for (const role of BUSY_ROLES) {
    for (const status of ACTIVE) {
      const c = kids([child('B', role, status), child('D', role, status)]);
      const [text, json] = both({ m: AB, c, done: merged(['A']) });
      expect([text.out, text.code]).toEqual(['READY-IDLE none\n', 0]);
      expect(json.json.readyIdle).toEqual([]);
    }
  }
  // C waits on unmerged D, so it is not ready; A merged, so it is not listed.
  const r = run({ m: AB, c: kids([child('D')]), done: merged(['A']) });
  expect(r.out).toBe('READY-IDLE B\n');
});

test('only author, reviewer and council children that are running make a ticket busy', () => {
  for (const role of ['sweeper', 'other']) {
    expect(run({ m: AB, c: kids([child('B', role), child('D')]), done: merged(['A']) }).out).toBe('READY-IDLE B\n');
  }
  for (const status of STOPPED) {
    const r = run({ m: AB, c: kids([child('B', 'author', status), child('D')]), done: merged(['A']) });
    expect([r.out, r.code]).toEqual(['READY-IDLE B\n', 2]);
  }
});

test('a running child for another ticket with a similar title never hides the idle ticket', () => {
  const m = map([['retry-backoff'], ['retry-backoff-v2']]);
  const lookalike = child('retry-backoff-v2', 'author', 'running', { title: 'retry-backoff', threadTitle: 'retry-backoff' });
  const r = run({ m, c: kids([lookalike]) });
  expect([r.out, r.code]).toEqual(['READY-IDLE retry-backoff\n', 2]);
  // A child that names the ticket only in its title is unreadable, never a match.
  const titled = { role: 'author', status: 'running', run: 'run-2', title: 'retry-backoff' };
  const u = run({ m, c: kids([lookalike, titled]), json: true });
  expect(u.code).toBe(2);
  expect(state(u, 'children')).toBe('unknown');
  expect(u.json.readyIdle).toBeNull();
});

test('an unreadable child or stale snapshot is unknown and never an empty READY-IDLE', () => {
  const cases = {
    'missing ticket': [kids([{ role: 'author', status: 'running', run: 'r' }]), 'children'],
    'unknown ticket': [kids([child('Z')]), 'children'],
    'non-string ticket': [kids([child(7)]), 'children'],
    'unknown role': [kids([child('B', SECRET)]), 'children'],
    'missing role': [kids([{ ticket: 'B', status: 'running', run: 'r' }]), 'children'],
    'unknown status': [kids([child('B', 'author', SECRET)]), 'children'],
    'child not an object': [kids(['B']), 'children'],
    'stale snapshot': [kids([child('B'), child('D')], '2026-12-18T09:49:59Z'), 'snapshot'],
    'future snapshot': [kids([child('B'), child('D')], '2026-12-18T10:01:01Z'), 'snapshot'],
    'missing capturedAt': [{ format: 'axstack-children/1', children: [] }, 'snapshot'],
    'unparseable capturedAt': [kids([], 'yesterday'), 'snapshot'],
  };
  for (const [name, [c, term]] of Object.entries(cases)) {
    const [text, json] = both({ m: AB, c, done: merged(['A']) });
    expect([name, text.code, text.out]).toEqual([name, 2, 'READY-IDLE unknown\n']);
    expect([name, json.code, state(json, term), json.json.readyIdle]).toEqual([name, 2, 'unknown', null]);
    expect([name, state(json, 'ready-idle')]).toEqual([name, 'unknown']);
    expect(json.out).not.toContain(SECRET);
  }
  // Exactly at the ten-minute window is still fresh.
  expect(run({ m: AB, c: kids([child('B'), child('D')], '2026-12-18T09:50:00Z'), done: merged(['A']) }).code).toBe(0);
});

test('a merged id the map does not know is unknown', () => {
  const r = run({ m: AB, c: kids([child('B'), child('D')]), done: merged(['A', 'Q']), json: true });
  expect([r.code, state(r, 'merged'), r.json.readyIdle]).toEqual([2, 'unknown', null]);
});

test('none prints one line, exits 0 and carries no authority or thread text', () => {
  const c = kids([child('B', 'author', 'running', { thread: SECRET }), child('D', 'council', 'waiting')]);
  const [text, json] = both({ m: AB, c, done: merged(['A']) });
  expect(text.out).toBe('READY-IDLE none\n');
  expect(text.code).toBe(0);
  expect(json.code).toBe(0);
  expect(json.json).toEqual({
    schemaVersion: 1, tool: 'ready-idle', mode: 'list',
    terms: TERMS.map((term) => ({ term, state: 'pass', evidence: expect.any(String) })),
    grantsAuthority: false, readyIdle: [],
  });
  for (const r of [text, json]) {
    expect(r.out).not.toContain(SECRET);
    expect(r.out).not.toContain('run-1');
  }
  // Every term is present, in order, on every path.
  const listed = run({ m: AB, done: merged(['A']), json: true });
  expect(listed.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(listed.json.grantsAuthority).toBe(false);
});

test('invalid input or usage exits 1 without echoing values', () => {
  const good = { m: AB, c: kids([]), done: merged(['A']) };
  const cases = {
    'children format': { ...good, c: { ...kids([]), format: SECRET } },
    'children not an array': { ...good, c: { format: 'axstack-children/1', capturedAt: FRESH, children: SECRET } },
    'merged format': { ...good, done: { format: 'axstack-merged/2', tickets: [] } },
    'merged entry': { ...good, done: merged([7]) },
    'map without tickets': { ...good, m: { tickets: SECRET } },
    'duplicate id': { ...good, m: map([['A'], ['A']]) },
    'unknown dependency': { ...good, m: map([['A', ['Q']]]) },
    'reserved id none': { ...good, m: map([['none']]), done: merged([]) },
    'reserved id unknown': { ...good, m: map([['unknown']]), done: merged([]) },
    'bad --now': { ...good, now: SECRET },
    'unknown flag': { ...good, extra: ['--title'] },
  };
  for (const [name, opts] of Object.entries(cases)) {
    const r = run(opts);
    expect([name, r.code, r.out]).toEqual([name, 1, '']);
    expect(r.err).not.toContain(SECRET);
  }
  const notJson = run({ ...good, c: `{"secret": "${SECRET}"` });
  expect([notJson.code, notJson.err.includes(SECRET)]).toEqual([1, false]);
  const missing = Bun.spawnSync([process.execPath, '--no-env-file', script, 'list', '--map', save(AB)], { stdout: 'pipe', stderr: 'pipe' });
  expect(missing.exitCode).toBe(1);
});

test('--help exits 0 and documents flags, inputs, freshness, side effects and authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help'], { stdout: 'pipe', stderr: 'pipe' });
  expect(r.exitCode).toBe(0);
  const help = r.stdout.toString();
  for (const needle of ['--map', '--children', '--merged', '--now', '--json', 'axstack-children/1', 'axstack-merged/1',
    'author|reviewer|council|sweeper|other', ...ACTIVE, '10 minutes', 'Side effects', 'never grants authority', ...TERMS]) {
    expect([needle, help.includes(needle)]).toEqual([needle, true]);
  }
});

// Ready work prose: drivers must check capacity, start ready work at once and print the READY-IDLE line.
const parallelPath = `${repo}/skills/axstack/references/parallel-first.md`;
const readyWork = (text) => text.split('## Ready work')[1].split('\n## ')[0];
const startsAll = (text) => requires(readyWork(text), /drivers must check review capacity, CPU, memory, disk and budget/i,
  /then start every ready ticket, review and Council at once/i, /separate worktrees with disjoint files/i,
  /serialize only on real dependencies or shared resources/i);
const printsLine = (text) => requires(readyWork(text), /drivers must print/i, /`ready-idle\.js list`/, /`READY-IDLE` line/,
  /beside WAIT lines/);

// Remove a phrase even where the prose wraps it across lines.
const drop = (text, phrase, to = '') => {
  const pattern = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'));
  expect([phrase, pattern.test(text)]).toEqual([phrase, true]);
  return text.replace(pattern, to);
};

test('Ready work makes starting ready work and the READY-IDLE line mandatory', () => {
  const text = readFileSync(parallelPath, 'utf8');
  expect(startsAll(text)).toBe(true);
  expect(printsLine(text)).toBe(true);
  const reasons = reasonOf(readyWork(text));
  expect(reasons).toContain('idle ready work wastes wall time');
  expect(reasons).toContain('the owner sees idle ready work');
  // Dropping "must" or the READY-IDLE line breaks the rule, so that this test catches the edit.
  expect(startsAll(drop(text, 'Drivers must check', 'Drivers check'))).toBe(false);
  // Dropping any capacity check fails too.
  for (const check of ['review capacity, ', 'CPU, ', 'memory, ', 'disk and budget', 'check review capacity, CPU, memory, disk and budget, then ']) {
    expect([check, startsAll(drop(text, check))]).toEqual([check, false]);
  }
  expect(printsLine(drop(text, 'Drivers must print', 'Drivers print'))).toBe(false);
  expect(printsLine(drop(text, ' as a `READY-IDLE` line'))).toBe(false);
});

test('parallel-first.md does not grow past its 1065 bytes on main', () => {
  expect(statSync(parallelPath).size).toBeLessThanOrEqual(1065);
});

// Timestamps parse with fleet.js time(): impossible dates, non-ISO text and offsets it rejects are not times.
const BAD_TIMES = ['2026-02-30T10:00:00Z', '2026-12-18', 'yesterday', '2026-12-18T10:00:00+0530', '2026-12-18T10:00:00+05',
  'Fri, 18 Dec 2026 10:00:00 GMT', '2026-13-01T10:00:00Z'];

test('an invalid capturedAt is unknown and exits 2, even beside an impossible --now date pair', () => {
  const busy = [child('B'), child('D')];
  for (const at of BAD_TIMES) {
    const r = run({ m: AB, c: kids(busy, at), done: merged(['A']), json: true });
    expect([at, r.code, state(r, 'snapshot'), r.json?.readyIdle]).toEqual([at, 2, 'unknown', null]);
  }
  // The reviewer's trigger: Date.parse rolls 2026-02-30 to 2026-03-02.
  const rolled = run({ m: AB, c: kids(busy, '2026-02-30T10:00:00Z'), done: merged(['A']), now: '2026-03-02T10:00:00Z' });
  expect([rolled.code, rolled.out]).toEqual([2, 'READY-IDLE unknown\n']);
  // An offset fleet.js accepts still parses.
  expect(run({ m: AB, c: kids(busy, '2026-12-18T15:28:00+05:30'), done: merged(['A']) }).code).toBe(0);
});

test('an invalid --now is invalid input and exits 1', () => {
  const busy = kids([child('B'), child('D')], '2026-03-02T10:00:00Z');
  for (const now of BAD_TIMES) {
    const r = run({ m: AB, c: busy, done: merged(['A']), now });
    expect([now, r.code, r.out]).toEqual([now, 1, '']);
  }
  // The reversed trigger: an impossible --now beside a real capturedAt.
  const reversed = run({ m: AB, c: kids([child('B'), child('D')], '2026-03-02T10:00:00Z'), done: merged(['A']), now: '2026-02-30T10:00:00Z' });
  expect(reversed.code).toBe(1);
});

// Map contract, as ticket-check documents it: dependencies are unique map ids and acyclic.
test('a map with a self, duplicate, unknown or cyclic dependency is invalid input', () => {
  const cases = {
    'self dependency': map([['A', ['A']]]),
    'two-ticket cycle': map([['A', ['B']], ['B', ['A']]]),
    'three-ticket cycle': map([['A', ['C']], ['B', ['A']], ['C', ['B']], ['D']]),
    'duplicate dependency': map([['A'], ['B', ['A', 'A']]]),
    'unknown dependency': map([['A', ['Q']]]),
    'non-string dependency': { tickets: [{ id: 'A', dependencies: [] }, { id: 'B', dependencies: [1] }] },
    'dependencies not an array': { tickets: [{ id: 'A', dependencies: 'B' }, { id: 'B', dependencies: [] }] },
  };
  for (const [name, m] of Object.entries(cases)) {
    const r = run({ m, c: kids([]), done: merged([]) });
    expect([name, r.code, r.out]).toEqual([name, 1, '']);
  }
});

test('a valid multi-dependency map passes and lists only tickets whose every dependency merged', () => {
  const m = map([['A'], ['B'], ['C', ['A', 'B']], ['D', ['A', 'B', 'C']], ['E', ['C']]]);
  expect(run({ m, done: merged(['A']), c: kids([child('B')]) }).out).toBe('READY-IDLE none\n');
  const both2 = run({ m, done: merged(['A', 'B']) });
  expect([both2.out, both2.code]).toEqual(['READY-IDLE C\n', 2]);
  expect(run({ m, done: merged(['A', 'B', 'C']) }).out).toBe('READY-IDLE D E\n');
  expect(run({ m, done: merged(['A', 'B', 'C']), c: kids([child('D', 'reviewer'), child('E', 'council', 'queued')]) }).code).toBe(0);
});

// Ids follow ticket-check's token rule: no whitespace, Unicode control or format characters.
const INVISIBLE = ['none\u200b', 'B\u200d', 'B\u0007', '\u2060unknown', 'B\u00a0', 'B\ufeff', ' B'];

test('an invisible character in any id is invalid input, so no line can read as none', () => {
  for (const bad of INVISIBLE) {
    const asMap = run({ m: map([[bad]]), done: merged([]) });
    expect([JSON.stringify(bad), 'map', asMap.code, asMap.out]).toEqual([JSON.stringify(bad), 'map', 1, '']);
    const asDep = run({ m: { tickets: [{ id: 'A', dependencies: [bad] }] }, done: merged([]) });
    expect([JSON.stringify(bad), 'dependency', asDep.code]).toEqual([JSON.stringify(bad), 'dependency', 1]);
    const asChild = run({ m: AB, c: kids([child(bad), child('D')]), done: merged(['A']) });
    expect([JSON.stringify(bad), 'child', asChild.code, asChild.out]).toEqual([JSON.stringify(bad), 'child', 1, '']);
    const asMerged = run({ m: AB, c: kids([child('B'), child('D')]), done: merged(['A', bad]) });
    expect([JSON.stringify(bad), 'merged', asMerged.code, asMerged.out]).toEqual([JSON.stringify(bad), 'merged', 1, '']);
  }
});

test('reserved ids hold in any letter case', () => {
  for (const id of ['NONE', 'None', 'UNKNOWN', 'Unknown']) {
    const r = run({ m: map([[id]]), done: merged([]) });
    expect([id, r.code, r.out]).toEqual([id, 1, '']);
  }
});

// Strict decoding: raw bytes stand in for the token RAW in a JSON fixture.
const RAW = 'RAWBYTES';
const withBytes = (value, bytes) => {
  const [head, tail] = JSON.stringify(value).split(RAW);
  return Buffer.concat([Buffer.from(head), Buffer.from(bytes), Buffer.from(tail)]);
};
const BOM = [0xef, 0xbb, 0xbf];
// A stray continuation byte, a lone lead byte, an overlong slash, a CESU surrogate and a truncated sequence.
const BAD_BYTES = { stray: [0xff], lead: [0xc3], overlong: [0xc0, 0xaf], surrogate: [0xed, 0xa0, 0x80], truncated: [0xe2, 0x82] };

test('a BOM-prefixed file exits 1 in every position', () => {
  const good = { m: AB, c: kids([child('B'), child('D')]), done: merged(['A']) };
  const bom = (v) => Buffer.concat([Buffer.from(BOM), Buffer.from(JSON.stringify(v))]);
  for (const [name, opts] of Object.entries({ map: { ...good, m: bom(AB) }, children: { ...good, c: bom(good.c) },
    merged: { ...good, done: bom(good.done) } })) {
    const r = run(opts);
    expect([name, r.code, r.out]).toEqual([name, 1, '']);
  }
});

test('an invalid byte in an ignored field exits 1 in each file', () => {
  for (const [name, bytes] of Object.entries(BAD_BYTES)) {
    const m = withBytes({ tickets: [{ id: 'A', dependencies: [], title: `x${RAW}` }, { id: 'B', dependencies: ['A'] },
      { id: 'C', dependencies: ['D'] }, { id: 'D', dependencies: [] }] }, bytes);
    const c = withBytes(kids([child('B', 'author', 'running', { title: `x${RAW}` }), child('D')]), bytes);
    const done = withBytes({ ...merged(['A']), note: `x${RAW}` }, bytes);
    const good = { m: AB, c: kids([child('B'), child('D')]), done: merged(['A']) };
    for (const [file, opts] of Object.entries({ map: { ...good, m }, children: { ...good, c }, merged: { ...good, done } })) {
      const r = run(opts);
      expect([name, file, r.code, r.out]).toEqual([name, file, 1, '']);
    }
  }
});

test('invalid bytes in ids never collapse into a match', () => {
  // Round 2: map B<ff> and child B<fe> both decoded to B\ufffd, so the idle ticket looked busy.
  const m = withBytes(map([['A'], [`B${RAW}`, ['A']]]), [0xff]);
  const busy = run({ m, c: withBytes(kids([child(`B${RAW}`)]), [0xfe]), done: merged(['A']) });
  expect([busy.code, busy.out]).toEqual([1, '']);
  const done = run({ m: withBytes(map([[`A${RAW}`], ['B']]), [0xff]), c: kids([child('B')]), done: withBytes(merged([`A${RAW}`]), [0xfe]) });
  expect([done.code, done.out]).toEqual([1, '']);
});

test('valid multilingual metadata in ignored fields still passes', () => {
  const words = 'Caf\u00e9 \u65e5\u672c\u8a9e \u0928\u092e\u0938\u094d\u0924\u0947 \u0645\u0631\u062d\u0628\u0627 \ud83d\ude80';
  const m = { tickets: AB.tickets.map((t) => ({ ...t, title: words })) };
  const c = kids([child('B', 'author', 'running', { title: words }), child('D')]);
  const r = run({ m, c, done: { ...merged(['A']), note: words } });
  expect([r.code, r.out]).toEqual([0, 'READY-IDLE none\n']);
});

// Exact id grammar: ^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$, with none and unknown reserved in any case.
const POSITIONS = {
  map: (id) => ({ m: map([[id]]), done: merged([]) }),
  dependency: (id) => ({ m: { tickets: [{ id: 'A', dependencies: [id] }] }, done: merged([]) }),
  child: (id) => ({ m: AB, c: kids([child(id), child('D')]), done: merged(['A']) }),
  merged: (id) => ({ m: AB, c: kids([child('B'), child('D')]), done: merged(['A', id]) }),
};

test('readable ids from real maps stay valid in every position', () => {
  const m = map([['Accounts'], ['PR-B'], ['a.b'], ['alias-paths', ['Accounts']], ['v2-migration', ['a.b']], ['x'.repeat(64)]]);
  const r = run({ m, c: kids([child('PR-B'), child('v2-migration', 'reviewer')]), done: merged(['Accounts', 'a.b']) });
  expect([r.code, r.out]).toEqual([2, `READY-IDLE alias-paths ${'x'.repeat(64)}\n`]);
  expect(run({ m, done: merged([]) }).out).toBe(`READY-IDLE Accounts PR-B a.b ${'x'.repeat(64)}\n`);
});

test('ids of 65 characters or with an underscore are invalid input in every position', () => {
  for (const bad of ['a'.repeat(65), 'alias_paths', '_A', 'A_']) {
    for (const [where, opts] of Object.entries(POSITIONS)) {
      const r = run(opts(bad));
      expect([bad.length, bad.slice(0, 12), where, r.code]).toEqual([bad.length, bad.slice(0, 12), where, 1]);
    }
  }
});

// Look-alikes across categories; every one is invalid input wherever an id appears.
const LOOKALIKES = {
  'variation selector on none': 'none\ufe0f',
  'grapheme joiner on unknown': 'unknown\u034f',
  'variation selector': 'A\ufe0f',
  'combining acute': 'A\u0301',
  'zero-width space': 'A\u200b',
  'word joiner': '\u2060A',
  'soft hyphen': 'A\u00ad',
  'Hangul filler': 'A\u3164',
  'Braille blank': 'A\u2800',
  'Cyrillic o': 'n\u043ene',
  'Cyrillic A': '\u0410',
  'full-width none': '\uff4e\uff4f\uff4e\uff45',
  'full-width A': '\uff21',
  'astral tag': 'A\u{e0041}',
  'lone high surrogate': 'A\ud800',
  'lone low surrogate': '\udc00A',
  'replacement character': 'A\ufffd',
  'ANSI escape': '\u001b[31mA',
  'no-break space': 'A\u00a0B',
  space: 'A B',
  'leading hyphen': '-A',
  'leading dot': '.A',
  backticks: '`A`',
  slash: 'A/B',
  empty: '',
};

test('look-alike ids are invalid input in every position', () => {
  for (const [name, bad] of Object.entries(LOOKALIKES)) {
    for (const [where, opts] of Object.entries(POSITIONS)) {
      const r = run(opts(bad));
      expect([name, where, r.code]).toEqual([name, where, 1]);
    }
  }
});

// The predicate the CLI uses, swept over every code point; the CLI matrix above covers each category end to end.
const { ticketId } = await import(script);
const ALNUM = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789');
const TAIL = new Set([...ALNUM, '.', '-']);

test('every code point as a prefix or suffix of none, unknown and A follows the exact grammar', () => {
  let wrong = 0;
  let accepted = 0;
  let checked = 0;
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    const ch = String.fromCodePoint(cp);
    for (const base of ['none', 'unknown', 'A']) {
      for (const [id, ok] of [[base + ch, TAIL.has(ch)], [ch + base, ALNUM.has(ch)]]) {
        const got = ticketId(id);
        checked++;
        if (got !== null) accepted++;
        if (got !== (ok ? id : null)) wrong++;
      }
    }
  }
  expect([checked, wrong, accepted]).toEqual([0x110000 * 6, 0, 3 * TAIL.size + 3 * ALNUM.size]);
  for (const reserved of ['none', 'NONE', 'Unknown', 'uNkNoWn']) expect(ticketId(reserved)).toBeNull();
  for (const notString of [7, null, undefined, ['A'], { id: 'A' }]) expect(ticketId(notString)).toBeNull();
});

// A dependency chain as long as fits under the 1 MiB input limit, written in either order.
// Short base-36 ids make the chain as deep as the limit allows (about 29,000 tickets).
// forward: ticket 0 depends on ticket 1, 1 on 2 and so on, so the last ticket is the only ready one.
const chainId = (i) => i.toString(36);
function chainMap(forward) {
  const LIMIT = 1024 * 1024;
  const entry = (i, n) => ({ id: chainId(i),
    dependencies: forward ? (i + 1 < n ? [chainId(i + 1)] : []) : (i > 0 ? [chainId(i - 1)] : []) });
  const size = (e) => Buffer.byteLength(JSON.stringify(e));
  // {"tickets":[ ... ]} plus one comma between entries; only the last forward entry depends on n.
  let interior = 0;
  let n = 1;
  while (13 + (n + 1) + interior + size(entry(n - 1, Infinity)) + size(entry(n, n + 1)) <= LIMIT) {
    interior += size(entry(n - 1, Infinity));
    n++;
  }
  const text = JSON.stringify({ tickets: Array.from({ length: n }, (_, i) => entry(i, n)) });
  return { n, text };
}

test('a dependency chain near the 1 MiB limit is checked without recursion in either order', () => {
  const got = [];
  const want = [];
  for (const forward of [true, false]) {
    const { n, text } = chainMap(forward);
    expect(Buffer.byteLength(text)).toBeGreaterThan(1024 * 1024 - 64);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1024 * 1024);
    expect(n).toBeGreaterThan(29000);
    const r = run({ m: text, c: kids([]), done: merged([]) });
    got.push([forward, n, r.code, r.out, r.err]);
    want.push([forward, n, 2, `READY-IDLE ${chainId(forward ? n - 1 : 0)}\n`, '']);
  }
  expect(got).toEqual(want);
});

// Each input is checked as a regular file of at most 1 MiB before any read, so that nothing blocks or reads past it.
function runPaths(paths) {
  const args = ['list', '--map', paths.m, '--children', paths.c, '--merged', paths.d, '--now', NOW];
  const started = performance.now();
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], { cwd: repo, stdout: 'pipe', stderr: 'pipe',
    timeout: 5000, killSignal: 'SIGKILL' });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString(), ms: performance.now() - started };
}

test('a FIFO, a symlink, a device or a file over 1 MiB is invalid input before any read', () => {
  const good = { m: save(AB), c: save(kids([child('B'), child('D')])), d: save(merged(['A'])) };
  expect(runPaths(good).code).toBe(0);
  const fifo = `${dir}/input-fifo`;
  expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
  // One symlink per flag, each to that flag's own valid file, so that only the link itself is wrong.
  const links = Object.fromEntries(['m', 'c', 'd'].map((flag) => {
    const link = `${dir}/input-link-${flag}.json`;
    symlinkSync(good[flag], link);
    return [flag, link];
  }));
  const over = save(`${JSON.stringify(AB)}${' '.repeat(1024 * 1024 + 1 - Buffer.byteLength(JSON.stringify(AB)))}`);
  expect(statSync(over).size).toBe(1024 * 1024 + 1);
  const atLimit = save(`${JSON.stringify(AB)}${' '.repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(AB)))}`);
  expect(runPaths({ ...good, m: atLimit }).code).toBe(0);
  const got = [];
  const want = [];
  for (const [name, pathFor] of Object.entries({ fifo: () => fifo, symlink: (flag) => links[flag], 'dev-zero': () => '/dev/zero',
    'over-1-MiB': () => over })) {
    for (const flag of ['m', 'c', 'd']) {
      const path = pathFor(flag);
      const r = runPaths({ ...good, [flag]: path });
      got.push([name, flag, r.code, r.out, r.err.includes(path) || r.err.includes(dir), r.ms < 4000]);
      want.push([name, flag, 1, '', false, true]);
    }
  }
  expect(got).toEqual(want);
}, 30000);
