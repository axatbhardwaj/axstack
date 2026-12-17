import { readFileSync } from 'node:fs';

const help = `Usage:
  axstack fleet facts --snapshot FILE [--now ISO] [--stale-after SECONDS] [--json]
  axstack fleet brief --spec ID --rev REV --spec-file PATH --map FILE --base SHA
    --env ID --project ID --source URL --authority-file FILE --grant TEXT ...
    [--exclude TEXT ...] [--parent-brief FILE]

Read local inputs and print to stdout only (no writes, no network).
facts reads one JSON snapshot (- for stdin). --now defaults to the current time,
--stale-after to 900 seconds. --json prints rows and terms instead of text.
brief hashes --spec-file and --map, binds --spec and --rev to a 40-hex --base,
--env and --project, and quotes --authority-file verbatim with its t3-thread://
--source. Repeat --grant and --exclude for individual entries. --parent-brief
limits grants and supplies inherited exclusions.
Exit 0 for passing facts or a brief, 1 for invalid input, 2 for empty rows,
failed or unknown terms, or a grant wider than the parent's.

axstack-status/1 spec=<id>@<rev> state=<token> prs=<url>@<sha>:<checks>[,…]|- wait=<url>[,…]|- hold=<code>:<owner>|- next=<rest of line>`;

const present = value => typeof value === 'string' && value.trim().length > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hex = /^[a-fA-F0-9]{40}$/;
const list = (items, valid) => Array.isArray(items) && items.every(valid);

function options(command, args) {
  const required = command === 'facts' ? ['snapshot']
    : ['spec', 'rev', 'spec-file', 'map', 'base', 'env', 'project', 'source', 'authority-file', 'grant'];
  const optional = command === 'facts' ? ['now', 'stale-after', 'json'] : ['exclude', 'parent-brief'];
  const values = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const key = flag.slice(2);
    if (!flag.startsWith('--') || ![...required, ...optional].includes(key)) throw Error('unexpected ' + flag);
    const repeat = key === 'grant' || key === 'exclude';
    if (!repeat && key in values) throw Error('duplicate ' + flag);
    if (key === 'json') {
      values.json = true;
      continue;
    }
    const value = args[++i];
    if (!present(value) || value.startsWith('--') || /[\r\n]/.test(value)) throw Error('invalid ' + flag);
    if (repeat) (values[key] ??= []).push(value);
    else values[key] = value;
  }
  for (const key of required) if (!(key in values)) throw Error('missing --' + key);
  return values;
}

export function parseStatus(line) {
  if (!present(line)) return null;
  const match = /^axstack-status\/1 spec=([^@\s]+)@([^@\s]+) state=(\S+) prs=(\S+) wait=(\S+) hold=(-|[^\s:]+:\S+) next=(.+)$/.exec(line);
  if (!match) return null;
  const [, id, rev, state, refs, waits, hold, next] = match;
  const prs = [];
  for (const ref of refs === '-' ? [] : refs.split(',')) {
    const parts = /^(https?:\/\/[^@\s]+)@([a-fA-F0-9]{40}):(.+)$/.exec(ref);
    if (!parts) return null;
    prs.push({ url: parts[1], sha: parts[2], checks: parts[3] });
  }
  const wait = waits === '-' ? [] : waits.split(',');
  if (wait.some(url => !/^https?:\/\/\S+$/.test(url)) || !present(next)) return null;
  return { id, rev, state, prs, wait, hold, next };
}

function validate(data) {
  const named = item => record(item) && present(item.id);
  const optional = (value, valid) => value == null || valid(value);
  if (!record(data) ||
      !list(data.rows, r => named(r) && optional(r.threadId, present) &&
        optional(r.statusLine, v => typeof v === 'string') && optional(r.authority, record) &&
        optional(r.admission, record) && optional(r.relayedEventIds, ids => list(ids, present))) ||
      !list(data.threads, t => named(t) && optional(t.parentId, present) &&
        optional(t.messages, messages => list(messages, text => typeof text === 'string'))) ||
      !list(data.prs, p => record(p) && present(p.url) && hex.test(p.headSha) && list(p.checks, record)) ||
      !list(data.watches, present) || !list(data.events, e => named(e) && present(e.prUrl))) {
    throw Error('invalid snapshot shape');
  }
  for (const ids of [data.rows.map(r => r.id), data.threads.map(t => t.id), data.prs.map(p => p.url)]) {
    if (new Set(ids).size !== ids.length) throw Error('ambiguous snapshot identity');
  }
}

const term = (value, detail) => ({ value, detail });
const pass = detail => term('pass', detail);
const fail = detail => term('fail', detail);
const unknown = detail => term('unknown', detail);
const na = term('n/a', '-');

function worst(values) {
  return values.find(t => t.value === 'fail') ?? values.find(t => t.value === 'unknown') ?? values[0] ?? na;
}

function time(iso) {
  return typeof iso === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(iso)
    ? Date.parse(iso) : NaN;
}

function freshness(observedAt, opts) {
  const now = opts.now ? time(opts.now) : Date.now();
  const limit = opts['stale-after'] ?? '900';
  if (!Number.isFinite(now) || !/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit))) {
    throw Error('invalid --now or --stale-after');
  }
  const age = Math.abs(now - time(observedAt));
  return age <= Number(limit) * 1000 ? pass(observedAt) : unknown('stale or invalid observation');
}

function settled(id, threads) {
  const pending = new Set([id]);
  let missing;
  for (const current of pending) {
    const thread = threads.find(t => t.id === current);
    if (['running', 'waiting'].includes(thread?.state)) return fail(current + ' live');
    if (!['idle', 'completed', 'failed', 'cancelled', 'interrupted'].includes(thread?.state)) missing = current;
    for (const t of threads) {
      if (t.parentId !== current) continue;
      if (pending.has(t.id)) missing = t.id;
      pending.add(t.id);
    }
  }
  return missing ? unknown(missing + ' unresolved') : pass('all terminal');
}

function checks(pr) {
  if (!pr?.checks.length) return unknown('no checks');
  return worst(pr.checks.map(({ status, conclusion }) => {
    if (['failure', 'cancelled', 'timed_out', 'action_required'].includes(conclusion)) return fail(conclusion);
    return status === 'completed' && ['success', 'neutral', 'skipped'].includes(conclusion)
      ? pass('checks complete') : unknown('pending or unrecognized check');
  }));
}

function authority(source, threads) {
  if (!present(source?.sourceThreadId) || !present(source.quote)) return unknown('missing authority');
  const messages = threads.find(t => t.id === source.sourceThreadId)?.messages;
  if (!messages) return unknown('no source messages');
  return messages.some(text => text.includes(source.quote)) ? pass('verbatim') : fail('quote absent');
}

function admission({ host, projectPresent, author, reviewer }) {
  if (host === null || host === false || projectPresent === false ||
      [author, reviewer].some(code => code === false || (Number.isInteger(code) && code !== 0))) {
    return fail('host, project or dispatch failed');
  }
  return present(host) && projectPresent === true && author === 0 && reviewer === 0
    ? pass(host) : unknown('incomplete placement');
}

function rowTerms(row, data, fresh) {
  const { threadId, statusLine } = row;
  const status = threadId && parseStatus(statusLine);
  const refs = (status?.prs ?? []).map(ref => ({ ...ref, forge: data.prs.find(p => p.url === ref.url) }));
  const wait = status?.wait ?? [];
  const unwatched = wait.find(url => !data.watches.includes(url));
  const urls = new Set([...wait, ...refs.map(ref => ref.url)]);
  const ids = new Set(data.events.filter(e => urls.has(e.prUrl)).map(e => e.id));
  const pending = [...ids].filter(id => !row.relayedEventIds?.includes(id));
  return {
    fresh,
    thread: !threadId ? na : data.threads.some(t => t.id === threadId) ? pass(threadId) : unknown(threadId),
    status: !threadId ? na : !statusLine ? unknown('missing status')
      : status?.id === row.id ? pass(status.state) : fail('invalid or mismatched status'),
    settled: status?.state === 'done' ? settled(threadId, data.threads) : na,
    head: worst(refs.map(({ url, sha, forge }) => !forge ? unknown(url)
      : forge.headSha.toLowerCase() === sha.toLowerCase() ? pass(url) : fail(url))),
    checks: worst(refs.map(ref => checks(ref.forge))),
    watch: !wait.length ? na : unwatched ? fail(unwatched) : pass('all watched'),
    relay: !ids.size ? na : pending.length ? fail(pending.join(', ')) : pass('all relayed'),
    authority: authority(row.authority, data.threads),
    admission: threadId ? na : admission(row.admission ?? {}),
    hold: !threadId ? na : status?.hold === '-' ? pass('clear') : fail(status?.hold ?? 'status unavailable'),
  };
}

function facts(opts) {
  const data = JSON.parse(readFileSync(opts.snapshot === '-' ? 0 : opts.snapshot, 'utf8'));
  validate(data);
  const observedAt = data.observedAt ?? null;
  const fresh = freshness(observedAt, opts);
  const rows = data.rows.map(row => ({ id: row.id, terms: rowTerms(row, data, fresh) }));
  if (opts.json) console.log(JSON.stringify({ observedAt, rows }));
  else if (!rows.length) console.log('rows n/a');
  else for (const { id, terms } of rows) {
    for (const [name, { value, detail }] of Object.entries(terms)) console.log(id, name, value, detail);
  }
  return rows.length && rows.every(r => Object.values(r.terms).every(t => ['pass', 'n/a'].includes(t.value))) ? 0 : 2;
}

export function main(argv) {
  const [command, ...args] = argv;
  try {
    if ((command === '--help' && !args.length) ||
        (['facts', 'brief'].includes(command) && args.length === 1 && args[0] === '--help')) {
      console.log(help);
      return 0;
    }
    if (command === 'facts') return facts(options(command, args));
    throw Error('expected facts or brief');
  } catch (error) {
    console.error('fleet: ' + error.message);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(Bun.argv.slice(2));
