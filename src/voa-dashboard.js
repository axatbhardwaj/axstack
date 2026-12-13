import { average, groups, measure, percent } from './voa-progress.js';

const styles = `
:root {
  color-scheme: light dark;
  --ink: var(--foreground, light-dark(#101522, #f4f6fb));
  --ground: var(--background, light-dark(#ffffff, #07080d));
  --subtle: color-mix(in srgb, var(--ink) 75%, var(--ground));
  --line: color-mix(in srgb, var(--ink) 20%, var(--ground));
  --data: var(--success, light-dark(#006c48, #39ff88));
  --action: var(--info, light-dark(#005394, #4cc2ff));
}
html, body, main { background: transparent !important; margin: 0 }
body { color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; font-variant-numeric: tabular-nums }
main { max-width: 62rem; margin-inline: auto; overflow-wrap: anywhere }
section {
  backdrop-filter: blur(18px);
  background: color-mix(in srgb, var(--card, light-dark(#f3f5fa, #12141f)) 34%, transparent);
  padding: 1rem; border-radius: var(--radius, .9rem); margin-block: .75rem;
}
h1, h2, h3, p { margin: 0 }
h1, h2 { line-height: 1.2; letter-spacing: -.035em }
h1 { font-size: clamp(1.7rem, 5vw, 2.5rem) }
h2 { font-size: 1.45rem }
h3 { font-size: 1.1rem; margin-top: 1rem }
p, small { color: var(--subtle); font-size: .92rem }
strong { color: var(--ink) }
.warn { color: color-mix(in srgb, var(--warning, light-dark(#8a4400, #ffc56c)) 55%, var(--ink)) }
header, .feeds { display: flex; flex-wrap: wrap; align-items: baseline; gap: .25rem 1rem }
header { justify-content: space-between }
.feeds { margin-top: .75rem }
article, details + details { border-top: 1px solid var(--line) }
article { margin-top: .8rem }
summary { cursor: pointer; padding: .7rem 0 }
summary::marker { color: var(--action) }
summary:focus-visible { outline: 2px solid var(--action); outline-offset: 2px }
ul { padding-left: 1.2rem; margin: .25rem 0 .75rem }
li { padding-block: .2rem }
details details { border-left: 2px solid var(--line); padding-left: .75rem }
details details details details { border-left: none; padding-left: 0 }
.scopes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .9rem; margin-top: .75rem }
.scopes strong { font-size: 1.35rem; letter-spacing: -.03em }
progress { display: block; width: 100%; height: .85rem; accent-color: var(--data) }
`;

const escapeText = (value) => Bun.escapeHTML(String(value));
const meta = (...items) => escapeText(items.filter(Boolean).join(' · '));
const rows = (items, render) => items.map(render).join('');
const list = (items, render) => (items.length ? `<ul>${rows(items, (item) => `<li>${render(item)}</li>`)}</ul>` : '');

function freshness({ at, gaps = [] }, minutes, now) {
  const stale = now - at > minutes * 60_000;
  const stamp = new Date(at).toISOString().slice(0, 16).replace('T', ' ');
  return `<p>${stale ? '<strong class="warn">Stale</strong>' : 'Updated'} · ${stamp} UTC</p>
    ${gaps.length ? `<p class="warn">Gaps · ${escapeText(gaps.join(' · '))}</p>` : ''}`;
}

function uniqueTickets(tickets) {
  return [...new Map(tickets.map((ticket) => [ticket.id, ticket])).values()];
}

function ticketCount(tickets) {
  return tickets.length ? `${tickets.filter((t) => t.done).length}/${tickets.length} tickets done` : 'Unmatched';
}

function goalRow(goal) {
  const tickets = uniqueTickets(goal.tickets);
  const dependency = goal.dependencies.length ? `Depends on ${goal.dependencies.join(', ')}` : '';
  return `<details><summary><strong>${escapeText(goal.title)}</strong> · ${escapeText(goal.owner || 'Unassigned')}
    <small> · ${ticketCount(tickets)}</small>${goal.review ? ' · <strong class="warn">Review needed</strong>' : ''}</summary>
    <p>${meta(goal.checked ? 'Checked' : 'Unchecked', dependency)}</p>
    ${list(tickets, (ticket) => meta(ticket.title, ticket.owner, ticket.status))}</details>`;
}

function blockerRow(blocker, hours) {
  const { title, owner, by, affected } = blocker;
  const waiting = by.length && `Waiting on ${by.join(', ')}`;
  const impacts = affected.length && `Affects ${affected.join(', ')}`;
  return `<strong class="warn">${hours}h</strong> ${escapeText(title)}
    <p>${meta(owner || 'Unassigned', waiting, impacts)}</p>`;
}

function weekly(week, now) {
  if (!week) return '<h2>Weekly goals</h2><p>Weekly report unavailable</p>';
  const tickets = uniqueTickets(week.goals.flatMap((goal) => goal.tickets));
  // A delayed refresh cannot confirm additional hours of blocking.
  const hours = (blocker) => Math.floor((week.at - blocker.since) / 3_600_000);
  const blockers = week.blockers
    .filter((b) => Number.isFinite(b.since) && hours(b) >= 8)
    .sort((a, b) => a.since - b.since);
  const notes = week.assessments ?? [];
  return `<header><h2>Week ${escapeText(week.week)} · ${escapeText(week.plan || 'Weekly goals')}</h2>
    ${tickets.length ? `<strong>${ticketCount(tickets)}</strong>` : ''}</header>
    <p>${meta(week.start, week.end, week.cycle)}</p>${freshness(week, 135, now)}
    <h3>Team blockers · 8h+ observed</h3>
    ${list(blockers, (b) => blockerRow(b, hours(b))) || '<p>None observed</p>'}
    <h3>Weekly goals</h3>${rows(week.goals, goalRow) || '<p>No goals reported</p>'}
    <h3>Model summaries</h3>${list(notes, (entry) => escapeText(entry.note)) || '<p>No summaries available</p>'}`;
}

function checkpoint({ point, fraction, children }) {
  const label = `<strong>${percent(fraction)}%</strong> ${escapeText(point.title)}
    <small>${meta(point.mine && 'Mine', point.area, point.owner, point.status)}</small>`;
  return children.length
    ? `<details><summary>${label}</summary>${rows(children, checkpoint)}</details>`
    : `<p>${label}</p>`;
}

function scope(name, points) {
  if (!points.length) return `<div>${escapeText(name)} <small>No tickets</small></div>`;
  const value = percent(average(points));
  const done = points.filter((p) => p.fraction === 1).length;
  return `<label>${escapeText(name)} <strong>${value}%</strong>
    <progress max="100" value="${value}"></progress><small>${done}/${points.length} done</small></label>`;
}

function feature(slice) {
  const points = slice.checkpoints.map(measure);
  return `<article><h3>${escapeText(slice.title)}</h3><p>${escapeText(slice.project)}</p>
    <div class="scopes">
      ${rows(groups(points), ([name, items]) => scope(name, items))}
    </div>
    ${points.length ? `<details><summary>Checkpoints</summary>${rows(points, checkpoint)}</details>` : ''}
    </article>`;
}

export function renderDashboard({ status, slices, week }) {
  const now = Date.now();
  const feeds = Object.entries(status.feeds);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>Axstack VOA</title><style>${styles}</style></head>
<body><main>
<section><header><h1>Axstack VOA</h1>${freshness(status, 30, now)}</header>
<div class="feeds">${rows(feeds, ([name, count]) => `<span>${escapeText(name)} <strong>${escapeText(count)}</strong></span>`) || 'No feeds reported'}</div></section>
<section>${weekly(week, now)}</section>
<section><h2>Feature slices</h2>${rows(slices, feature) || '<p>No feature slices</p>'}</section>
</main></body></html>`;
}
