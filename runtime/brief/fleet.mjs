// Adapted from Axstack 12.0.0, scripts/fleet.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostDecision, readHolds } from '../fleet/holds.mjs';

const help = `Usage:
  node runtime/brief/fleet.mjs facts --snapshot FILE [--now ISO] [--stale-after SECONDS] [--json]
  node runtime/brief/fleet.mjs brief --spec ID --rev REV --spec-file PATH --map FILE --base SHA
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

export const OWNER_HOLD_CODES = Object.freeze(['consent', 'credential', 'irreversible']);
const ownerCodes = `${OWNER_HOLD_CODES.slice(0, -1).join(', ')} or ${OWNER_HOLD_CODES.at(-1)}`;

const factsHelp = `Snapshot schema (one JSON object, [] denotes an array):
  observedAt: ISO timestamp
  rows: [{id, threadId|null, statusLine, authority: {sourceThreadId, quote},
          relayedEventIds: [id], admission: {host|null, projectPresent, author, reviewer}}]
  threads: [{id, parentId|null, state, messages: [text]}]
  prs: [{url, headSha: 40 hex, checks: [{name, status, conclusion|null}]}]
  watches: [url]
  events: [{id, prUrl, kind}]

Term rules (pass|fail|unknown|n/a). Inapplicable terms are n/a.
  fresh     | Within the time window passes. Stale or invalid time is unknown.
  thread    | Assigned thread found passes. Absent thread is unknown.
  status    | Assigned row needs a parseable matching spec id. Missing is unknown.
  settled   | For done, thread and transitive descendants must be terminal
            | (idle, completed, failed, cancelled, interrupted). Running or waiting
            | fails. Missing, cyclic or unrecognized state is unknown.
  head      | Each PR SHA must match the forge. Missing PR is unknown.
  checks    | Completed success, neutral or skipped pass. Failure, cancelled,
            | timed_out or action_required fail. Pending or empty is unknown.
  watch     | Every wait URL must be watched.
  relay     | Each distinct event id for PR or wait URLs must be relayed.
  authority | Quote must occur verbatim in a source message. Missing evidence is unknown.
  admission | Unassigned rows need a host, projectPresent true and both exits zero.
            | Null host, false or nonzero fails. Missing evidence is unknown.
  hold      | Assigned rows pass only with hold=-. Other holds fail:
            | owner <code>:<owner> for ${ownerCodes},
            | automatable <code>:<owner> for all other codes.
Text fields are JSON-escaped. Tools should prefer --json.
For multiple PRs, fail takes precedence over unknown and then pass.`;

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
    if (repeat) {
      values[key] ??= [];
      values[key].push(value);
    } else values[key] = value;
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
      ('hosts' in data && !list(data.hosts, h => record(h) && record(h.card))) ||
      !list(data.rows, r => named(r) && optional(r.threadId, present) &&
        optional(r.statusLine, v => typeof v === 'string') && optional(r.authority, record) &&
        optional(r.admission, record) && optional(r.relayedEventIds, ids => list(ids, present))) ||
      !list(data.threads, t => named(t) && optional(t.parentId, present) &&
        optional(t.messages, messages => list(messages, text => typeof text === 'string'))) ||
      !list(data.prs, p => record(p) && present(p.url) && present(p.headSha) && hex.test(p.headSha) &&
        list(p.checks, c => record(c) && present(c.name) && present(c.status) && optional(c.conclusion, present))) ||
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

export function time(iso) {
  const timestamp = typeof iso === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(iso)
    ? Date.parse(iso) : NaN;
  if (!Number.isFinite(timestamp)) return NaN;
  const day = iso.slice(0, 10);
  return new Date(day).toISOString().startsWith(day) ? timestamp : NaN;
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
  if (!messages?.length) return unknown('no source messages');
  return messages.some(text => text.includes(source.quote)) ? pass('verbatim') : fail('quote absent');
}

function admission({ host, projectPresent, author, reviewer }, holds) {
  if (host === null || host === false || projectPresent === false ||
      [author, reviewer].some(code => code === false || (Number.isInteger(code) && code !== 0))) {
    return fail('host, project or dispatch failed');
  }
  if (present(host)) {
    const [, name] = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?([^@]+)$/.exec(host) ?? [];
    const decision = hostDecision(holds, name);
    if (!decision.offer) {
      return holds.state === 'unknown' || decision.reason.startsWith('host identity not confirmed')
        ? unknown(decision.reason) : fail(decision.reason);
    }
  }
  return present(host) && projectPresent === true && author === 0 && reviewer === 0
    ? pass(host) : unknown('incomplete placement');
}

function holdTerm(hold) {
  if (!hold) return fail('status unavailable');
  if (hold === '-') return pass('clear');
  const owner = OWNER_HOLD_CODES.includes(hold.split(':', 1)[0]);
  return fail((owner ? 'owner ' : 'automatable ') + hold);
}

function rowTerms(row, data, fresh, holds) {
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
    admission: threadId ? na : admission(row.admission ?? {}, holds),
    hold: threadId ? holdTerm(status?.hold) : na,
  };
}

export function readSnapshot(pathOrDash) {
  const data = JSON.parse(readFileSync(pathOrDash === '-' ? 0 : pathOrDash, 'utf8'));
  validate(data);
  return data;
}

export function textField(value) {
  return JSON.stringify(value).slice(1, -1).replace(/[\u0020\u007f-\u009f\u2028\u2029]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

function facts(opts) {
  const data = readSnapshot(opts.snapshot);
  const observedAt = data.observedAt ?? null;
  const fresh = freshness(observedAt, opts);
  const holds = data.rows.some(row => !row.threadId) ? readHolds() : null;
  const rows = data.rows.map(row => ({ id: row.id, terms: rowTerms(row, data, fresh, holds) }));
  if (opts.json) console.log(JSON.stringify({ observedAt, rows }));
  else if (!rows.length) console.log('rows n/a');
  else for (const { id, terms } of rows) {
    for (const [name, { value, detail }] of Object.entries(terms)) {
      console.log([textField(id), name, value, textField(detail)].join(' '));
    }
  }
  return rows.length && rows.every(r => Object.values(r.terms).every(t => ['pass', 'n/a'].includes(t.value))) ? 0 : 2;
}

export function main(argv) {
  const [command, ...args] = argv;
  try {
    if ((command === '--help' && !args.length) ||
        (['facts', 'brief'].includes(command) && args.length === 1 && args[0] === '--help')) {
      console.log(command === 'facts' ? help + '\n\n' + factsHelp : help);
      return 0;
    }
    if (command === 'brief') return brief(options(command, args));
    if (command === 'facts') return facts(options(command, args));
    throw Error('expected facts or brief');
  } catch (error) {
    console.error('fleet: ' + error.message);
    return 1;
  }
}

function parentTerms(path) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const grants = lines.indexOf('## Grants');
  const exclusions = lines.indexOf('## Exclusions');
  const end = lines.indexOf('## Return');
  const entries = lines.slice(grants + 1, exclusions);
  const limits = lines.slice(exclusions + 1, end);
  if (!lines[0].startsWith('axstack-brief/1 spec=') ||
      !(grants > 0 && exclusions > grants + 1 && end > exclusions + 1) ||
      !entries.every(line => /^- grant: .*?\S.*$/.test(line)) ||
      !(limits.length === 1 && limits[0] === '- none' || limits.every(line => /^- exclude: .*?\S.*$/.test(line))) ||
      lines.lastIndexOf('## Exclusions') !== exclusions || lines.lastIndexOf('## Grants') !== grants) {
    throw Error('invalid parent brief');
  }
  return { entries, limits: limits.filter(line => line !== '- none') };
}

function hash(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function brief(opts) {
  if (!hex.test(opts.base)) throw Error('invalid --base');
  if (!/^t3-thread:\/\/\S+$/.test(opts.source)) throw Error('invalid --source');
  if (/[@\s]/.test(opts.spec + opts.rev)) throw Error('invalid spec or revision');
  const words = readFileSync(opts['authority-file'], 'utf8');
  if (!present(words)) throw Error('empty authority');
  const specHash = hash(opts['spec-file']);
  const mapHash = hash(opts.map);
  const inherited = opts['parent-brief'] ? parentTerms(opts['parent-brief']) : null;
  const wider = opts.grant.find(text => inherited && !inherited.entries.includes('- grant: ' + text));
  if (wider) {
    console.error('hold: grant "' + wider + '" widens parent');
    return 2;
  }
  const limits = new Set(inherited?.limits);
  for (const text of opts.exclude ?? []) limits.add('- exclude: ' + text);
  const spec = opts.spec + '@' + opts.rev;
  console.log([
    'axstack-brief/1 spec=' + spec,
    '## Spec',
    '- id: ' + opts.spec,
    '- revision: ' + opts.rev,
    '- spec sha256: ' + specHash,
    '- map sha256: ' + mapHash,
    '- base: ' + opts.base,
    '- environmentId: ' + opts.env,
    '- projectId: ' + opts.project,
    '## Authority',
    '- source: ' + opts.source,
    '- verify: read the source with t3_thread_read and find the words below verbatim before any act they authorize, otherwise hold that act.',
    ...words.replace(/\r\n?/g, '\n').replace(/\n$/, '').split(/\n/).map(line => '> ' + line),
    '## Grants',
    ...opts.grant.map(text => '- grant: ' + text),
    '## Exclusions',
    ...(limits.size ? limits : ['- none']),
    '## Return',
    'Final line of every turn: axstack-status/1 spec=' + spec +
      ' state=<state> prs=<url>@<sha>:<checks>|- wait=<urls>|- hold=<code>:<owner>|- next=<text>',
    `Hold for the owner only with code ${ownerCodes}. Resolve anything else from a source, a script or standing consent.`,
  ].join('\n'));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
