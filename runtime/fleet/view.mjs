#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, src/fleet-view.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { readSnapshot, textField, time } from './snapshot.mjs';
import { classify, TASK_CLASSES } from './host-placement.mjs';
import { hostDecision, readHolds } from './holds.mjs';

const help = `Usage:
  node view.mjs --snapshot FILE [--task CLASS] [--host NAME] [--now ISO] [--max-age SECONDS] [--json]

Read one local JSON snapshot (- for stdin) and print placement facts only.
No writes, no network, no SSH, no dispatch, no grants.
--task selects one class, default all. --host selects one host, default all.
--now defaults to the current time. --max-age defaults to 60 seconds.
--json prints { rows: [{ host, task, state, reason }] } instead of escaped text.
--help prints this help.
Exit 0 for eligible or excluded rows, 1 for invalid input, 2 for any unknown or no rows.`;

function options(args) {
  const values = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!['--snapshot', '--task', '--host', '--now', '--max-age', '--json'].includes(flag)) {
      throw Error('unexpected ' + flag);
    }
    const key = flag.slice(2);
    if (key in values) throw Error('duplicate ' + flag);
    if (key === 'json') {
      values.json = true;
      continue;
    }
    const value = args[++i];
    if (!value?.trim() || value.startsWith('--') || /[\r\n]/.test(value)) throw Error('invalid ' + flag);
    values[key] = value;
  }
  if (!values.snapshot) throw Error('missing --snapshot');
  const seconds = values['max-age'] ?? '60';
  const maxAgeMs = Number(seconds) * 1000;
  if (!/^\d+$/.test(seconds) || !Number.isSafeInteger(maxAgeMs)) throw Error('invalid --max-age');
  const nowMs = values.now === undefined ? Date.now() : time(values.now);
  if (!Number.isFinite(nowMs) || nowMs < 0) throw Error('invalid --now');
  const tasks = values.task ? [values.task] : TASK_CLASSES;
  // Reject unknown tasks even when no host matches.
  if (values.task && !TASK_CLASSES.includes(values.task)) {
    throw Error('unknown task class');
  }
  return { ...values, tasks, nowMs, maxAgeMs };
}

function hostName(card) {
  return typeof card.host === 'string' && card.host !== '' ? card.host : '_invalid';
}

function viewHoldDecision(holds, host) {
  const name = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?([^@]+)$/.exec(host)?.[1];
  return hostDecision(holds, name);
}

function withheldRows(host, tasks, holds, { probe, hold, reason }) {
  const state = holds.state === 'unknown' || (!hold && probe === 'none') ? 'unknown' : 'excluded';
  return tasks.map(task => ({ host, task, state, reason, ...(hold && { hold }) }));
}

function hostRows(card, observation, { tasks, nowMs, maxAgeMs }, holds) {
  const host = hostName(card);
  const decision = viewHoldDecision(holds, host);
  if (!decision.offer) return withheldRows(host, tasks, holds, decision);
  const rows = [];
  for (const task of tasks) {
    let input;
    try {
      input = JSON.stringify({ card, observation, task, nowMs, maxAgeMs });
    } catch {
      return tasks.map(task => ({ host, task, state: 'unknown', reason: 'malformed input' }));
    }
    const { state, reason } = classify(input);
    rows.push({ host, task, state, reason });
  }
  return rows;
}

export function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(help);
    return 0;
  }
  try {
    const opts = options(args);
    const { hosts = [] } = readSnapshot(opts.snapshot);
    // The snapshot clock only applies to its observations.
    const holds = readHolds();
    const rows = [];
    for (const { card, observation } of hosts) {
      if (opts.host && card.host !== opts.host) continue;
      rows.push(...hostRows(card, observation, opts, holds));
    }
    if (opts.host && rows.length === 0) {
      const decision = viewHoldDecision(holds, opts.host);
      if (decision.hold || holds.state === 'unknown') {
        rows.push(...withheldRows(opts.host, opts.tasks, holds, decision));
      }
    }
    if (opts.json) console.log(JSON.stringify({ rows }));
    else for (const { host, task, state, reason } of rows) {
      console.log([host, task, state, reason].map(textField).join(' '));
    }
    return !rows.length || rows.some(row => row.state === 'unknown') ? 2 : 0;
  } catch (error) {
    console.error('fleet view: ' + error.message);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
