import { expect, test } from 'bun:test';
import { symlinkSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { readVoaReport } from '../../src/voa-report.js';
import { makeTempRoot } from './helpers.js';

const minute = 60_000;
const hour = 60 * minute;
async function fixture(name, data) {
  const root = makeTempRoot();
  await Bun.write(join(root, name), JSON.stringify(data));
  return root;
}

function point(id, done, children = []) {
  return { id, title: 'Step', children, done };
}

test('list weights siblings equally, scopes top-level tickets and preserves the slices JSON', async () => {
  const partial = point('p', true, [point('a', true), point('b', false)]);
  const slices = [
    {
      project: 'Demo',
      title: 'Ship\nfeature',
      id: 'release',
      checkpoints: [
        { ...point('c', false, [partial, point('d', true)]), area: 'Platform', mine: true },
        { ...point('e', true), area: 'Mobile' },
      ],
    },
  ];
  const root = await fixture('snapshot.json', { at: Date.now(), slices });
  expect(await readVoaReport(root, 'list', false)).toBe(
    [
      'Demo · Ship feature (release) Mine 0/1 (75%) · Platform 0/1 (75%) · Mobile 1/1 (100%) · End to end 1/2 (88%)',
      '  75% c Step · Platform',
      '    50% p Step',
      '      100% a Step',
      '      0% b Step',
      '    100% d Step',
      '  100% e Step · Mobile',
    ].join('\n'),
  );
  expect(JSON.parse(await readVoaReport(root, 'list', true))).toEqual(slices);
});

test('list shows empty scopes, unscoped percentages and stale snapshots without rounding up to complete', async () => {
  const slice = { project: 'Demo', id: 's', title: 'Work' };
  const slices = [
    { ...slice, checkpoints: [{ ...point('x', false), area: 'UI' }] },
    { ...slice, id: 't', checkpoints: Array.from({ length: 201 }, (_, i) => point(String(i), i > 0)) },
    { ...slice, id: 'u', checkpoints: [] },
  ];
  const root = await fixture('snapshot.json', { at: Date.now() - 31 * minute, slices });
  const result = await readVoaReport(root, 'list', false);
  expect(result).toContain('Mine — · UI 0/1 (0%) · End to end 0/1 (0%)');
  expect(result).toContain('Work (t) End to end 200/201 (99%)');
  expect(result).toContain('Work (u) End to end —');
  expect(result).toContain('Stale');
});

test('status shows feed counts and gaps without disclosing underlying records', async () => {
  const at = Date.now() - 31 * minute;
  const root = await fixture('snapshot.json', {
    at,
    feeds: { Tasks: [{ title: 'hidden item' }], Mail: [] },
    slices: [{ title: 'hidden slice' }],
    notes: ['hidden note'],
    gaps: ['Calendar\rpartial'],
  });
  const result = await readVoaReport(root, 'status', false);
  expect(result).toContain('Stale');
  expect(result).toContain('Tasks 1');
  expect(result).toContain('Mail 0');
  expect(result).toContain('Calendar partial');
  expect(result).not.toContain('hidden');
  expect(JSON.parse(await readVoaReport(root, 'status', true))).toEqual({
    at,
    stale: true,
    counts: { Tasks: 1, Mail: 0 },
    slices: 1,
    gaps: 1,
  });
});

test('week limits blocker age to observed hours and keeps raw report JSON intact', async () => {
  const at = Date.now() - 136 * minute;
  const report = {
    plan: 'Demo',
    start: '2026-03-02',
    end: '2026-03-08',
    cycle: 'Sprint',
    at,
    goals: [
      { owner: 'Jo', title: 'Launch', tickets: [{ done: true }, { done: false }] },
      { owner: 'Kim', title: 'Design', tickets: [], review: true },
    ],
    blockers: [
      { id: 'unknown', since: null, owner: 'Jo', by: [] },
      { id: 'early', since: at - 8 * hour + 1, owner: 'Jo', by: [] },
      { id: 'ready', since: at - 8 * hour, owner: 'Kim', by: ['task A', 'task B'] },
    ],
    assessments: [{ model: 'Reader', note: 'One\x1b\nstep\u2028left' }],
    gaps: ['Delayed\u009bfeed'],
  };
  const root = await fixture('week.json', report);
  const result = await readVoaReport(root, 'week', false);
  expect(result).toContain(`Demo · 2026-03-02 to 2026-03-08 · Sprint · ${new Date(at).toISOString()}`);
  expect(result).toContain('Stale');
  expect(result).toContain('Jo · Launch · 1/2');
  expect(result).toContain('Kim · Design · unmatched · review');
  expect(result).toContain('ready Kim 8h task A, task B');
  expect(result).not.toContain('early');
  expect(result).not.toContain('unknown');
  expect(result).toContain('Reader · One  step left');
  expect(result).toContain('Coverage · Delayed feed');
  expect(JSON.parse(await readVoaReport(root, 'week', true))).toEqual(report);
});

test('a two-hour-old week is fresh even without model notes', async () => {
  const root = await fixture('week.json', {
    at: Date.now() - 2 * hour,
    plan: 'Demo',
    cycle: 'Sprint',
    start: '2026-03-02',
    end: '2026-03-08',
    goals: [],
    blockers: [],
  });
  expect(await readVoaReport(root, 'week', false)).not.toContain('Stale');
});

test('invalid input and linked files fail without including private rows in errors', async () => {
  const root = await fixture('snapshot.json', { at: Date.now(), feeds: { Bad: 'hidden' }, gaps: [], slices: [] });
  await expect(readVoaReport(root, 'status', true)).rejects.toThrow('Invalid VOA snapshot.json');
  symlinkSync('snapshot.json', join(root, 'week.json'));
  await expect(readVoaReport(root, 'week', true)).rejects.toThrow('Cannot read VOA week.json');
  await Bun.write(join(root, 'snapshot.json'), 'hidden{');
  await expect(readVoaReport(root, 'list', true)).rejects.toThrow('Invalid VOA snapshot.json');
});
