import { readSnapshot } from '../skills/axstack/scripts/fleet.js';
import { classify, TASK_CLASSES } from './host-placement.js';

const help = `Usage:
  axstack fleet view --snapshot FILE [--task CLASS] [--host NAME] [--now ISO] [--max-age SECONDS] [--json]

Read one local JSON snapshot (- for stdin) and print placement facts only.
No writes, no network, no SSH, no dispatch, no grants.
--task selects one class, default all. --host selects one host, default all.
--now defaults to the current time. --max-age defaults to 60 seconds.
--json prints { rows: [{ host, task, state, reason }] } instead of escaped text.
--help prints this help.
Exit 0 for eligible or excluded rows, 1 for invalid input, 2 for any unknown or no rows.`;

function parseTime(iso) {
  if (iso === undefined) return Date.now();
  const timestamp = Date.parse(iso);
  const day = iso.slice(0, 10);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(iso) ||
      !(timestamp >= 0) || !new Date(day).toISOString().startsWith(day)) throw Error('invalid --now');
  return timestamp;
}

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
  const nowMs = parseTime(values.now);
  const tasks = values.task ? [values.task] : TASK_CLASSES;
  // Validate even when no host matches, using the classifier's own diagnostic.
  if (values.task && !TASK_CLASSES.includes(values.task)) {
    classify({ card: null, observation: null, task: values.task, nowMs, maxAgeMs });
  }
  return { ...values, tasks, nowMs, maxAgeMs };
}

function textField(value) {
  return JSON.stringify(value).slice(1, -1).replace(/[\u0020\u007f-\u009f\u2028\u2029]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(help);
    return 0;
  }
  try {
    const opts = options(args);
    const { nowMs, maxAgeMs } = opts;
    const { hosts = [] } = readSnapshot(opts.snapshot);
    const rows = [];
    for (const { card, observation } of hosts) {
      if (opts.host && card.host !== opts.host) continue;
      for (const task of opts.tasks) {
        const { state, reason } = classify({ card, observation, task, nowMs, maxAgeMs });
        rows.push({ host: card.host ?? 'unknown', task, state, reason });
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
