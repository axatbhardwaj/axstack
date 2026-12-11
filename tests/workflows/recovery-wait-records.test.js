import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires } from './prose-contract.js';

// Wire field names are pinned on wait-record.js --help in wait-record.test.js; these are prose rules.
const read = (path) => readFileSync(`${import.meta.dir}/../../skills/${path}`, 'utf8');
const record = 'axstack/references/run-record.md';
const runtime = 'axstack/references/t3-runtime.md';
const watch = 'axstack-watch/references/watch-runtime.md';
const normalize = (text) => text.replace(/`/g, '').replace(/\s+/g, ' ');
function rule(name, path, concepts, paraphrase, direction, inverse, ban) {
  test(`wait: ${name}; removal/inversion/rewording`, () => {
    const accepts = (text) => ban ? prohibits(text, ban, ...concepts) : requires(text, ...concepts);
    checkRule(normalize(read(path)), accepts, paraphrase, [[direction, inverse]], concepts);
  });
}

// OWN-1: the record lives in progress.md and the turn ends on the helper self-check.
rule('waiting turn writes a v2 record under ## Wait in progress.md', record,
  [/before ending/i, /any waiting turn/i, /owning Coordinator\/Driver/i, /\bwrites a\b/i, /schemaVersion:2/i, /## Wait/, /progress\.md/],
  'Before ending any waiting turn, the owning Coordinator/Driver writes a schemaVersion:2 record under ## Wait in its progress.md.',
  /\bwrites a\b/i, 'omits a');
// The end-of-turn and creation-time rules keep both concepts, so genuine rewordings still pass.
const lastAction = /\b(?:final|last)\b/i;
const atCreation = /\b(?:when (?:it is |they are )?created|at creation(?: time)?|upon creation|on creation)\b/i;
rule('final command or tool call is the wait-record.js --run self-check', record,
  [/\bRun\b/, /wait-record\.js read/, /--thread <self>/, /--run <activeRunId>/, lastAction, /\bcommand\b/i, /\btool call\b/i, /waiting turn/i],
  'Run wait-record.js read --thread <self> --run <activeRunId> as the last action of the waiting turn, whether a command or a tool call.',
  lastAction, 'first');
rule('watch and schedule registrations are recorded when created', record,
  [/record every watch\/schedule/i, /exact ID/i, /scope/i, /owner/i, /lifetime/i, atCreation],
  "Record every watch/schedule's exact ID, scope, owner and lifetime at creation time.", atCreation, 'at cleanup');
test('wait: equivalent rewordings of the end-of-turn and creation rules still satisfy their contracts', () => {
  const text = normalize(read(record))
    .replace('as the final command or tool call of the waiting turn', 'as the last action of the waiting turn, whether a command or a tool call')
    .replace('lifetime when created', 'lifetime at creation time');
  expect(requires(text, /\bRun\b/, /wait-record\.js read/, /--run <activeRunId>/, lastAction, /\bcommand\b/i, /\btool call\b/i, /waiting turn/i)).toBe(true);
  expect(requires(text, /record every watch\/schedule/i, /exact ID/i, /lifetime/i, atCreation)).toBe(true);
  const commandOnly = normalize(read(record)).replace('final command or tool call', 'final command');
  expect(requires(commandOnly, /\bRun\b/, /wait-record\.js read/, lastAction, /\bcommand\b/i, /\btool call\b/i, /waiting turn/i)).toBe(false);
  const atCleanup = normalize(read(record)).replace('lifetime when created', 'lifetime at cleanup');
  expect(requires(atCleanup, /record every watch\/schedule/i, /exact ID/i, /lifetime/i, atCreation)).toBe(false);
});
rule('self-check receipt must match what was written', record,
  [/confirm/i, /exit 0/i, /\bpath\b/, /recordType/, /conditionId/, /runId/, /sha256/, /match/i],
  'Confirm exit 0 and that path, recordType, conditionId, runId and sha256 match the written record.',
  /confirm/i, 'ignore');
rule('record runId binds the latest native run', record,
  [/only/i, /## Wait record/, /runId/, /latest native run/i, /is current/i],
  'Only the ## Wait record whose runId is the latest native run is current.', /only/i, 'any');
rule('activity after the self-check or a later run is report-only', record,
  [/later owner activity/i, /after the self-check/i, /later run without a refreshed record/i, /report-only/i],
  'Later owner activity after the self-check or a later run without a refreshed record is report-only.',
  /report-only/i, 'eligible');
rule('the waiting turn reads its own activeRunId', record,
  [/runId/, /live/i, /activeRunId/, /t3_thread_read/],
  'Its runId is the live activeRunId read with t3_thread_read.', /live/i, 'remembered');

// OWN-2: one plain chat line, no JSON, silent unchanged scheduled wakes.
rule('a waiting turn ends with one plain chat line', record,
  [/end a normal waiting turn/i, /one plain chat line/i, /what you wait on/i, /what wakes you/i],
  'End a normal waiting turn with one plain chat line naming what you wait on and what wakes you.',
  /one plain chat line/i, 'a JSON block');
rule('no JSON wait or closing block in chat', record,
  [/JSON wait or closing block/i, /chat/i],
  'Never post a JSON wait or closing block in chat.', /never post/i, 'always post', /never post/i);
rule('unchanged scheduled wake refreshes the record and passes the self-check', record,
  [/unchanged scheduled wake/i, /refresh/i, /runId/, /same conditionId/i, /self-check/i],
  'On an unchanged scheduled wake, refresh runId under the same conditionId and pass the self-check.',
  /refresh/i, 'ignore');
rule('unchanged scheduled wake ends silently', record,
  [/end that turn/i, /chat text/i],
  'Then end that turn with no chat text.', /no chat text/i, 'a chat summary', /no chat text/i);
rule('failed refresh on that wake gets one hold line', record,
  [/failed refresh or self-check/i, /changed condition/i, /one actionable hold line/i],
  'A failed refresh or self-check on that wake is a changed condition that gets one actionable hold line.',
  /one actionable hold line/i, 'silence');
rule('watch: unchanged registered waits refresh ## Wait and self-check', watch,
  [/unchanged scheduled wake/i, /registered recovery wait/i, /refresh/i, /## Wait/, /self-check/i, /final command or tool call/i],
  'On an unchanged scheduled wake with a registered recovery wait, refresh its ## Wait record and pass the self-check as the final command or tool call.',
  /refresh/i, 'ignore');
rule('watch: that wake ends without text', watch,
  [/end the turn/i, /text or notification/i],
  'Then end the turn with no text or notification.', /no text/i, 'a status text', /no text or notification/i);
test('watch: the old structured-block silent-wake exception is retired', () => {
  expect(normalize(read(watch))).not.toMatch(/structured wait block|sole exception to the silent-wake rule/i);
  expect(read('axstack-watch/SKILL.md')).toContain('for recovery continuations and waiting-turn records.');
});

// OWN-3: a minimal run record on any waiting turn.
rule('the tiny-task exemption ends at a waiting turn', record,
  [/tiny-task exemption ends/i, /turn waits/i, /create a minimal one/i, /Driver: <threadId> \(sole writer\)/, /## Wait/],
  'The tiny-task exemption ends when a turn waits: create a minimal one with Driver: <threadId> (sole writer) and ## Wait.',
  /ends/i, 'continues');
rule('non-Git minimal records are private host state', record,
  [/~\/\.local\/state\/axstack\/runs\/<date>-wait-<short-topic>\/progress\.md/, /0700/, /0600/],
  'Otherwise write ~/.local/state/axstack/runs/<date>-wait-<short-topic>/progress.md with directory 0700 and file 0600.',
  /0600/, '0644');
test('the minimal record reuses the one run-init snippet', () => {
  expect([...read(record).matchAll(/run-init\.js /g)]).toHaveLength(1);
  expect(normalize(read(record))).toMatch(/Location and identity command with --slug wait-<short-topic>/);
});

// OWN-1: closing and worktree retention.
rule('owner closing overwrites ## Wait with a closing record', record,
  [/to end the registration/i, /overwrites/i, /## Wait/, /closing record/i, /same conditionId/i, /self-check/i],
  'To end the registration, the owner overwrites ## Wait with a closing record with the same conditionId and runs the self-check.',
  /overwrites/i, 'keeps');
rule('an open wait keeps the owner worktree', record,
  [/remove your own worktree/i, /waiting-turn record is open/i],
  'Never remove your own worktree while your waiting-turn record is open.', /never remove/i, 'always remove', /never remove/i);

// Preserved rules: parking, diagnosis, dedupe and discoverability.
rule('waiting differs from parking', record,
  [/parked/i, /reserved/i, /user-reply hold/i, /general waiting turn/i],
  'Parked is reserved for a user-reply hold, never a general waiting turn.', /never/i, 'also', /never/i);
rule('immediate diagnosis precedes waiting', runtime,
  [/Driver/i, /diagnoses|investigates/i, /stale reviews/i, /failing checks/i, /relevant upstream fixes/i, /immediately/i, /before ending a waiting turn/i],
  'The Driver immediately investigates stale reviews, failing checks and relevant upstream fixes before ending a waiting turn.', /diagnoses|investigates/i, 'ignores');
rule('same condition retains dedupe through revalidation', record,
  [/rewriting/i, /same conditionId/i, /never resets/i, /delivery deduplication/i],
  'Rewriting the same conditionId never resets delivery deduplication.', /never resets/i, 'resets', /never resets/i);
rule('queued wake receipts bind the recovery key', record,
  [/bind queued\/running wake receipts/i, /recovery key/i, /exact queue\/run IDs/i],
  'Bind queued/running wake receipts to the recovery key and exact queue/run IDs.', /bind/i, 'drop');

test('wait records are discoverable from runtime, lifecycle and recovery', () => {
  for (const path of [runtime, 'axstack/references/lifecycle.md', 'axstack/references/recovery-procedure.md']) {
    expect(loadedReferences(read(path)).some((link) => link.endsWith('run-record.md#waiting-turn-and-closing-records')), path).toBe(true);
  }
  expect(read(record)).toContain('\n## Waiting-turn and closing records\n');
  expect(read(record)).toContain('\n## Compact template\n');
  expect(read(record)).not.toMatch(/```json\n\{\n {2}"schemaVersion": 1/);
});
