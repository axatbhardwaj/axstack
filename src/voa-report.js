import { lstatSync } from 'node:fs';
import { join } from './posixpath.js';

import { average, groups, measure, percent, uniqueTickets } from './voa-progress.js';

const minute = 60_000;
const hour = 60 * minute;
function scope(label, points) {
  if (!points.length) return `${label} —`;
  const done = points.filter((p) => p.fraction === 1).length;
  return `${label} ${done}/${points.length} (${percent(average(points))}%)`;
}

function listLines(slices) {
  const lines = [];
  function visit({ point: { id, title, area }, fraction, children }, indent) {
    lines.push(`${indent}${percent(fraction)}% ${id} ${title}${area ? ' · ' + area : ''}`);
    for (const child of children) visit(child, indent + '  ');
  }
  for (const { project, title, id, checkpoints } of slices) {
    const points = checkpoints.map(measure);
    const summary = groups(points)
      .map(([name, items]) => scope(name, items))
      .join(' · ');
    lines.push(`${project} · ${title} (${id}) ${summary}`);
    for (const item of points) visit(item, '  ');
  }
  return lines;
}

function weekLines(report, stamp) {
  const { plan, start, end, cycle, goals, blockers, assessments = [], at } = report;
  const lines = [`${plan} · ${start} to ${end} · ${cycle} · ${stamp}`];
  for (const { owner, title, tickets: input, review } of goals) {
    const tickets = uniqueTickets(input);
    const done = tickets.filter((ticket) => ticket.done).length;
    const count = tickets.length ? `${done}/${tickets.length}` : 'unmatched';
    lines.push(`${owner} · ${title} · ${count}${review ? ' · review' : ''}`);
  }
  for (const { id, owner, since, by = [] } of blockers) {
    if (!Number.isFinite(since)) continue;
    const hours = Math.floor((at - since) / hour);
    if (hours >= 8) lines.push(`${id} ${owner} ${hours}h ${by.join(', ')}`.trimEnd());
  }
  for (const { model, note } of assessments) lines.push(`${model} · ${note}`);
  return lines;
}

function feedCounts(feeds) {
  if (!feeds || typeof feeds !== 'object' || Array.isArray(feeds)) throw new Error();
  return Object.entries(feeds).map(([name, rows]) => {
    if (!Array.isArray(rows)) throw new Error();
    return [name, rows.length];
  });
}

function format(data, view, json) {
  const { at, gaps = [], slices, feeds } = data;
  const weekly = view === 'week';
  const stamp = new Date(at).toISOString();
  const stale = Date.now() - at > (weekly ? 135 : 30) * minute;
  let lines;
  if (weekly) {
    if (json) return JSON.stringify(data);
    lines = weekLines(data, stamp);
  } else if (view === 'list') {
    if (json) return JSON.stringify(slices);
    lines = listLines(slices);
  } else {
    const counts = feedCounts(feeds);
    if (json) {
      return JSON.stringify({
        at,
        stale,
        counts: Object.fromEntries(counts),
        slices: slices.length,
        gaps: gaps.length,
      });
    }
    lines = [
      `External feeds · ${stamp}`,
      ...counts.map(([name, count]) => `${name} ${count}`),
      `Slices ${slices.length}`,
    ];
  }
  if (stale) lines.push(view === 'list' ? `Stale · ${stamp}` : 'Stale');
  if (gaps.length) lines.push(`Coverage · ${gaps.join(', ')}`);
  return lines.map((line) => line.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, ' ')).join('\n');
}

export async function readVoaData(stateDir, view, optional = false) {
  if (!['list', 'status', 'week'].includes(view)) throw new Error('Unknown VOA view');
  const name = view === 'week' ? 'week.json' : 'snapshot.json';
  const path = join(stateDir, name);
  let raw;
  try {
    if (!lstatSync(path).isFile()) throw new Error();
    raw = await Bun.file(path).text();
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw new Error(`Cannot read VOA ${name}`);
  }
  try {
    const data = JSON.parse(raw);
    const optionalList = (value) => value === undefined || Array.isArray(value);
    if (!Number.isFinite(data.at) || !optionalList(data.gaps)) throw new Error();
    if (view === 'week') {
      if (!Array.isArray(data.goals) || !Array.isArray(data.blockers)) throw new Error();
      for (const goal of data.goals) {
        if (!Array.isArray(goal.tickets) || !optionalList(goal.dependencies)) throw new Error();
      }
      for (const b of data.blockers) {
        if (!optionalList(b.by) || !optionalList(b.affected)) throw new Error();
      }
    } else if (!Array.isArray(data.slices)) throw new Error();
    return data;
  } catch {
    throw new Error(`Invalid VOA ${name}`);
  }
}

export async function readVoaReport(stateDir, view, json) {
  const data = await readVoaData(stateDir, view);
  try {
    return format(data, view, json);
  } catch {
    throw new Error(view === 'week' ? 'Invalid VOA week.json' : 'Invalid VOA snapshot.json');
  }
}

export function dashboardData(snapshot, week) {
  const { at, gaps, slices, feeds } = snapshot;
  return { status: { at, gaps, feeds: Object.fromEntries(feedCounts(feeds)) }, slices, week };
}
