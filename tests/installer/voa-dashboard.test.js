import { expect, test } from 'bun:test';
import { renderDashboard } from '../../src/voa-dashboard.js';

const hour = 3_600_000;
const at = Date.now() - 3 * hour;
const status = { at, feeds: { Inbox: 7 }, gaps: ['Partial import'] };
const ticket = { id: 'one', title: 'Test handoff', owner: 'Blue', status: 'Closed', done: true };
const blocker = { id: 'two', owner: 'Red', by: ['Blue'], affected: ['Green'] };
const week = {
  at,
  week: 15,
  start: '2025-04-07',
  end: '2025-04-13',
  plan: 'Pilot',
  cycle: 'Spring',
  url: 'https://private.invalid',
  seats: ['hidden-seat'],
  gaps: ['Missing notes'],
  goals: [
    {
      id: 'a',
      title: 'First goal',
      owner: 'Green',
      review: true,
      checked: false,
      dependencies: ['Red'],
      tickets: [ticket],
    },
    { id: 'b', title: 'Second goal', owner: 'Blue', dependencies: [], tickets: [ticket] },
    { id: 'c', title: 'Third goal', owner: '', dependencies: [], tickets: [] },
  ],
  blockers: [
    { ...blocker, title: 'Too early', since: at - 8 * hour + 1 },
    { ...blocker, title: 'Just reached', since: at - 8 * hour },
    { ...blocker, title: 'Oldest', since: at - 12 * hour },
  ],
  assessments: [{ model: 'hidden-model', note: 'Check the handoff', ids: ['hidden-id'] }],
};

const point = (title, done, children = []) => ({ id: title, title, done, children, baseline: children.length });
const slice = (checkpoints) => ({ id: 'feature', project: 'Pilot', title: 'Delivery', baseline: 2, checkpoints });
const visible = (html) => html.replace(/<style>.*?<\/style>|<[^>]+>/gs, ' ').replace(/\s+/g, ' ');

test('weekly coverage includes owners, distinct tickets, gaps and only observed 8h+ blockers', () => {
  const page = visible(renderDashboard({ status, week, slices: [] }));
  expect(page).toMatch(/Inbox 7/);
  expect(page.match(/Stale/g)).toHaveLength(2);
  for (const text of [
    'Partial import',
    'Missing notes',
    'Week 15',
    'Pilot',
    'Review needed',
    'Unassigned',
    'Unmatched',
    'Test handoff',
    'Check the handoff',
  ]) {
    expect(page).toContain(text);
  }
  expect(page).toContain('Week 15 · Pilot 1/1 tickets done');
  expect(page).toContain('First goal · Green');
  expect(page).toContain('Second goal · Blue');
  expect(page).toMatch(/12h Oldest .*Waiting on Blue .*Affects Green .*8h Just reached/);
  expect(page).not.toContain('Too early');
});

test('feed and weekly freshness have independent thresholds', () => {
  const recent = Date.now() - hour;
  const page = visible(
    renderDashboard({ status: { ...status, at: recent }, week: { ...week, at: recent }, slices: [] }),
  );
  expect(page.match(/Stale/g)).toHaveLength(1);
  expect(page).toMatch(/Stale .*Week 15 .*Updated/);
});

test('each sibling has equal weight and only top-level points determine scope', () => {
  const closed = point('Closed', true);
  const open = { ...point('Open', false), area: 'Platform' };
  const branch = point('Setup', true, [closed, point('Subtask', false, [closed, open])]);
  const slices = [
    slice([
      { ...branch, mine: true },
      { ...closed, area: 'Platform' },
    ]),
  ];
  const html = renderDashboard({ status, week: null, slices });
  expect(visible(html)).toMatch(/Mine 75% .*Platform 100% .*End to end 88%/);
  expect(html).toContain('<details>');
  expect(html).toContain('<summary>');
  expect(visible(html)).toContain('Subtask');
  expect(html.match(/<progress\b/g)).toHaveLength(3);
});

test('incomplete work cannot round to 100% and empty groups remain unknown', () => {
  let branch = point('Still open', false);
  for (let i = 0; i < 9; i++) branch = point('Split', true, [branch, point('Done', true)]);
  const page = visible(renderDashboard({ status, slices: [slice([branch])], week: null }));
  expect(page).toMatch(/End to end 99%/);
  expect(page).toContain('Weekly report unavailable');
  expect(visible(renderDashboard({ status, week: null, slices: [] }))).toContain('No feature slices');
});

test('renders only escaped display fields with no links, executable markup or external resources', () => {
  const payload = '<img src=x onerror="bad">&';
  const html = renderDashboard({
    status: { at, feeds: { [payload]: 1 }, gaps: [payload] },
    week: {
      ...week,
      goals: [{ ...week.goals[0], owner: payload }],
      assessments: [{ ...week.assessments[0], note: payload }],
    },
    slices: [slice([{ ...point(payload, true), url: week.url, thread: { threadId: 'hidden-thread' } }])],
  });
  expect(html.match(/&lt;img src=x onerror=&quot;bad&quot;&gt;&amp;/g)).toHaveLength(5);
  expect(html).not.toMatch(/hidden-|private\.invalid|<(script|img|a|link|iframe)\b|@import|url\(/i);
  expect(html).toContain('lang="en"');
  expect(html).toContain('name="viewport"');
  expect(html).toContain("default-src 'none'");
});

test('glass report adapts foreground and card tint to the system appearance', () => {
  const page = renderDashboard({ status, week: null, slices: [] });
  expect(page).toContain('color-scheme: light dark');
  expect(page).toContain('var(--foreground, light-dark(');
  expect(page).toContain('var(--card, light-dark(');
  expect(page).toContain('34%, transparent');
});
