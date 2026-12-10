import { test, expect } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkRule, requires, sentences } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');

// Structural contract checks only. Fresh model evaluation remains separate.

test('repairs: audits retain the explicitly loaded audit skill and holdouts', () => {
  const lifecycle = read('skills/axstack/references/lifecycle.md');
  expect(lifecycle).toMatch(/load[^\n]*axstack-audit\/SKILL\.md/i);
  expect(lifecycle).toMatch(/regression scenario[^.]*unchanged\s+holdout/i);
});

for (const path of ['skills/axstack/references/lifecycle.md', 'skills/axstack-audit/SKILL.md']) {
  const source = read(path).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ');
  test(`repairs: ${path} retains default auditing except for small-path runs`, () => {
    const concepts = [/auditing/i, /every substantive run/i,
      /(?:except|other than) small-path runs/i, /by default/i];
    const appliesToAll = (text) => sentences(text).some((sentence) => requires(sentence, ...concepts)
      && !/\b(?:on|in|for|to) (?:the )?(?:full[- ]path|implement(?:ation)?\b)/i.test(sentence));
    checkRule(source, appliesToAll,
      'Other than small-path runs, auditing is enabled by default for every substantive run.',
      [[/(?:except|other than) small-path runs/i, 'on the full path'],
        [/(?:except|other than) small-path runs/i, 'in Implement only'],
        [/(?:except|other than) small-path runs/i, 'including small-path runs'],
        [/every substantive run/i, 'every substantive run on the full path'],
        [/every substantive run/i, 'every substantive run in Implement only'],
        [/by default/i, 'only on request']], concepts);
  });
  test(`repairs: ${path} limits small-path auditing to explicit triggers`, () => {
    const concepts = [/small-path runs/i, /audit/i, /only/i, /on request/i,
      /\bmaterial deviation/i, /repeated repairs/i];
    checkRule(source, (text) => requires(text, ...concepts),
      'Small-path runs dispatch audit only on request, on a material deviation or after repeated repairs.',
      [[/only/i, 'also'], [/small-path runs/i, 'full-path runs']], concepts);
  });
}

test('repairs: both advisers cover Align, Spec, and consequential decisions', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const profiles = JSON.parse(read(`profiles/presets/${preset}.json`));
    for (const id of ['axstack-advisor-codex', 'axstack-advisor-claude']) {
      const notes = profiles.roles.find((role) => role.id === id)?.notes ?? '';
      expect(notes).toMatch(/Align/i);
      expect(notes).toMatch(/Spec/i);
      expect(notes).toMatch(id === 'axstack-advisor-claude' && preset !== 'codex-only' ? /debug L1/i : /(?:consequential decisions|intentionally absent)/i);
    }
  }
  const spec = read('skills/axstack-spec/SKILL.md');
  expect(spec).toMatch(/same bounded (?:evidence and question|question and evidence)/i);
});

test('repairs: arena skips optional failures and holds required seats', () => {
  const align = read('skills/axstack-brainstorm/references/arena.md');
  expect(align).toMatch(/confirmed Neon exhaustion or unavailability[^.]*missing proposal[^.]*continue/i);
  expect(align).toMatch(/required adviser, candidate, or judge[^.]*failed receipt holds[^.]*question/i);
  expect(align).toMatch(/record the gap[^.]*proposed question[^.]*caller[^.]*whether to proceed/i);
  expect(align).toMatch(/uncertain dispatch[^.]*reconcile natively[^.]*never treated as absent/i);
});

test('repairs: mutation authority distinguishes driver scope from PR owner scope', () => {
  const lifecycle = read('skills/axstack/references/lifecycle.md');
  expect(lifecycle).toMatch(/driver[\s\S]{0,180}external-tracker\s+mutations/i);
  expect(lifecycle).toMatch(/owner[\s\S]{0,240}PR-scoped[^.]*publication/i);
  expect(lifecycle).toMatch(/within user authority/i);
});

test('repairs: authored publishing accepts the mode-specific scope identity', () => {
  const review = read('skills/axstack-review/SKILL.md');
  const publishing = review.slice(review.indexOf('## Authored mode'), review.indexOf('## Standalone owner')) + review.slice(review.indexOf('## Publishing rule'), review.indexOf('## Report-only scope'));
  expect(publishing).toMatch(/new work[^.]*approved spec\s+identity/i);
  expect(publishing).toMatch(/adopted[^.]*accepted maintenance scope[\s\S]*?snapshot/i);
  expect(publishing).toMatch(/applicable scope identity|proportional scope identity/i);
});

test('repairs: every skill route target resolves in the package', () => {
  const routing = read('skills/axstack/references/routing.md');
  const targets = [...routing.matchAll(/-> `(axstack(?:-[a-z]+)?)`/g)].map((match) => match[1]);
  expect(targets.length).toBeGreaterThan(0);
  for (const target of new Set(targets)) {
    expect(existsSync(`${root}/skills/${target}/SKILL.md`), `missing route target ${target}`).toBe(true);
  }
});

test('repairs: ordinary handoff and resume stay governed by shared lifecycle', () => {
  const lifecycle = read('skills/axstack/references/lifecycle.md');
  expect(lifecycle).toContain('[T3 runtime](t3-runtime.md)');
  expect(lifecycle).toMatch(/explicit acceptance receipt[^.]*before changing ownership/i);
  expect(lifecycle).toMatch(/only an explicit user request to transfer\s+ownership/i);
  expect(lifecycle).toMatch(/Missing capability holds transfer[^.]*current owner retained/i);
});

// DOC-3: the Coordinator-orchestrated Driver rotation is the one carve-out from user-requested transfers.
const plain = (path) => read(path).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\s+/g, ' ');
test('repairs: lifecycle routes only Coordinator-orchestrated Driver rotation outside user-requested transfers', () => {
  const lifecycle = read('skills/axstack/references/lifecycle.md');
  expect(lifecycle).toMatch(/only an explicit user request to transfer\s+ownership/i);
  expect(lifecycle).toContain('(coordinator-runtime.md#stream-rotation)');
  expect(read('skills/axstack/references/coordinator-runtime.md')).toMatch(/^## Stream rotation$/m);
  const concepts = [/Coordinator-orchestrated/i, /Stream Driver rotation/i, /follows?/i, /Stream rotation/];
  checkRule(plain('skills/axstack/references/lifecycle.md'), (t) => requires(t, ...concepts),
    'Instead, a Coordinator-orchestrated Stream Driver rotation follows Stream rotation.',
    [[/Coordinator-orchestrated/i, 'self-initiated']], concepts);
});

// A route item owns the rotation when the Coordinator is the actor of the Driver rotation (active or passive),
// it links the Stream rotation target, and it carries no weakener or self-managed rotation.
const LINK = /\(coordinator-runtime\.md#stream-rotation\)/;
const COORDINATOR_LEADS = [
  /\bCoordinator[- ](?:orchestrated|led|driven|run|managed)\s+(?:Stream\s+)?Driver rotations?\b/i,
  /\b(?:Stream\s+)?Driver rotations?\s+(?:is\s+|are\s+)?(?:orchestrated|led|driven|run|managed|coordinated)\s+by\s+the\s+Coordinator\b/i,
  /\bCoordinator\s+(?:orchestrates|leads|drives|runs|coordinates)\s+(?:a\s+|the\s+|every\s+|each\s+)?(?:Stream\s+)?Driver rotations?\b/i,
  /\bCoordinator\s+(?:orchestrates|leads|drives|runs|coordinates)\s+(?:the\s+)?rotations?\s+of\s+(?:a\s+|the\s+|each\s+|every\s+)?(?:Stream\s+)?Drivers?\b/i,
  /\brotations?\s+of\s+(?:a\s+|the\s+|each\s+|every\s+)?(?:Stream\s+)?Drivers?\s+(?:is\s+|are\s+)?(?:orchestrated|led|driven|run|managed|coordinated)\s+by\s+the\s+Coordinator\b/i,
];
// Polarity is judged per clause. The Coordinator-led clause must be unhedged; any other clause that gives Drivers
// rotation must be a prohibition, and a self-managed or copied-for-visibility framing fails.
const NEG = /\b(?:never|not|no|cannot)\b|n't\b/i;
const HEDGE = /\b(?:optional|may(?!\s+(?:not|never)\b)|might|could|unless|self[- ]\w+|copied|cc|visibility|informed)\b/i;
// One ban predicate serves both subjects. A clause is a ban only when its subject (Driver or Coordinator) starts the
// clause and the negation governs the rotation verb itself; "not required to wait before rotating", "no longer
// prohibited" or a Coordinator mentioned in passing never count.
const ROTATE = String.raw`(?:independently\s+)?rotat\w*`;
const START = String.raw`(?:initiate|start|trigger|run)\s+(?:their\s+own\s+|its\s+own\s+|a\s+)?rotat\w*`;
const ACT = String.raw`(?:${ROTATE}|${START})`;
const BAN_PREDICATE = [
  String.raw`(?:must|may|should|do|does|can|will)\s+(?:not|never)\s+${ACT}`,
  String.raw`(?:(?:must|may|should|do|does|can|will)\s+)?under\s+no\s+circumstances\s+${ACT}`,
  String.raw`(?:cannot|never|don't|doesn't|can't|mustn't|shouldn't|won't)\s+${ACT}`,
  String.raw`(?:are|is)\s+not\s+(?:allowed|permitted|authori[sz]ed|free)\s+to\s+${ROTATE}`,
  String.raw`(?:are|is)\s+(?:forbidden|prohibited|disallowed|barred)\s+(?:by\s+[\w'-]+(?:\s+[\w'-]+)?\s+)?from\s+${ROTATE}`,
].join('|');
// A Driver subject may carry up to two qualifiers ("the outgoing Driver", "an active Stream Driver").
const DRIVER_SUBJECT = String.raw`(?:(?:a|an|the|each|every)\s+)?(?:(?!(?:Coordinator|and|or)\b)[\w-]+\s+){0,2}?(?:Stream\s+)?Drivers?`;
const DRIVER_BAN = new RegExp(String.raw`^${DRIVER_SUBJECT}\s+(?:${BAN_PREDICATE})`, 'i');
const COORDINATOR_BAN = new RegExp(String.raw`^(?:the\s+)?Coordinator\s+(?:${BAN_PREDICATE})`, 'i');
// Leading or parenthetical timing phrases ("after a brief timeout", "after a timeout and handoff") are dropped so the
// subject meets its verb. The phrase stops before any subject, modal, ban or rotation word, so those are always kept.
const STOP = String.raw`(?:Coordinator|Drivers?|rotat\w*|must|may|should|can|cannot|never|not|no|do|does|will|are|is|free|allowed|permitted|authori[sz]ed|forbidden|prohibited|disallowed|barred|under|they|it)\b`;
const TIMING = new RegExp(String.raw`,?\s*\b(?:after|before|during|in|on|at|upon)\s+(?:(?!${STOP})[\w'-]+(?:\s+|(?=,)|$)){1,6}\s*,?`, 'gi');
const stripTiming = (clause) => clause.replace(TIMING, ' ').replace(/\s+/g, ' ').replace(/^[\s,]+/, '').trim();
// Hard boundaries, plus conjunctions only when a new subject follows, so "timeout and handoff" stays one phrase.
const SUBJECT = String.raw`(?:${DRIVER_SUBJECT}|(?:(?:a|the|no|other|only)\s+)?(?:Coordinator|they|it|rotations?))\b`;
const clausesOf = (prose) => prose.split(new RegExp(String.raw`(?<=[.;:])\s+|\s+->\s+|,?\s+(?:and|but|while|yet|whereas|when|whenever|if|unless|because)\s+(?=${SUBJECT})`, 'i'))
  .map((c) => c.trim()).filter(Boolean);
const ownsRotation = (item) => {
  const prose = item.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^-\s+/, '');
  const clauses = clausesOf(prose);
  const leads = (c) => COORDINATOR_LEADS.some((re) => re.test(c));
  // Only the matched Coordinator-led predicate is exempt; whatever else its clause says is still judged.
  const rest = (c) => COORDINATOR_LEADS.reduce((text, re) => text.replace(new RegExp(re.source, 'gi'), ' '), c).replace(/\s+/g, ' ').trim();
  const authority = clauses.some((c) => leads(c) && !NEG.test(c) && !HEDGE.test(c));
  const competing = clauses.map(rest).some((c) => /\b(?:Drivers?|itself|themselves)\b/i.test(c) && /\brotat\w*/i.test(c)
    && !DRIVER_BAN.test(stripTiming(c)));
  const coordinatorBanned = clauses.map(rest).some((c) => COORDINATOR_BAN.test(stripTiming(c)));
  return LINK.test(item) && authority && !competing && !coordinatorBanned && !HEDGE.test(prose);
};
const rotationRoute = (text) => text.split(/\n(?=- )/).some(ownsRotation);
const ROUTE = '[Stream rotation](coordinator-runtime.md#stream-rotation)';
test('repairs: routing sends Coordinator-orchestrated Driver rotation to Stream rotation', () => {
  const routing = read('skills/axstack/references/routing.md');
  expect(rotationRoute(routing)).toBe(true);
  // Controls replace the owning item, found by its link target, with explicit fixtures independent of its wording.
  const item = routing.split('\n').find((line) => line.startsWith('- ') && LINK.test(line));
  expect(item).toBeDefined();
  const withItem = (replacement) => routing.replace(item, replacement);
  for (const equivalent of [`- Driver rotation led by the Coordinator -> follow ${ROUTE}.`,
    `- Coordinator-orchestrated Stream Driver rotation -> ${ROUTE}.`,
    `- Every Driver rotation is coordinated by the Coordinator -> ${ROUTE}.`,
    `- The Coordinator orchestrates a Stream Driver rotation: follow ${ROUTE}.`,
    `- The Coordinator leads rotation of Stream Drivers. Follow ${ROUTE}.`,
    `- Rotation of Stream Drivers is led by the Coordinator -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers must not rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation and Drivers must not rotate themselves -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation, but Drivers never rotate themselves -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers may not rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers are forbidden from rotating themselves -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers after a timeout must not rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. After a timeout, Drivers must not rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers must under no circumstances rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers, after a timeout, must not rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. A handoff from the Coordinator should not trigger rotation. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers may never rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers after a brief timeout must not rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers, after a brief timeout, must not rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers under no circumstances rotate themselves. Follow ${ROUTE}.`]) {
    expect(rotationRoute(withItem(equivalent)), equivalent).toBe(true);
  }
  for (const control of ['',
    `- Self-managed Driver rotation, with the Coordinator copied for visibility -> ${ROUTE}.`,
    `- Driver rotation, with the Coordinator informed -> ${ROUTE}.`,
    `- Coordinator-orchestrated Stream Driver rotation is optional -> ${ROUTE}.`,
    `- Coordinator-orchestrated Stream Driver rotation -> [Lifecycle](lifecycle.md).`,
    `- Stream Driver rotation -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers can rotate themselves too. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation, and a Driver may also start its own rotation -> ${ROUTE}.`,
    `- Coordinator-orchestrated Stream Driver rotation; Drivers rotate themselves when idle -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers are also free to rotate independently. Follow ${ROUTE}.`,
    `- The Coordinator does not lead Stream Driver rotation -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation and Drivers can rotate themselves too -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation while Drivers rotate independently -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers are not required to wait for the Coordinator before rotating themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers do not need permission to rotate themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers are free to rotate themselves when the Coordinator is prohibited from rotating them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator is prohibited from rotating Drivers -> ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers can rotate themselves if the Coordinator cannot rotate them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers are no longer prohibited from rotating themselves. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers after a timeout rotate independently. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator after a handoff must not rotate them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers, after a timeout, rotate independently. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator, after a handoff, must not rotate them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. Drivers after a timeout and handoff rotate independently. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator must under no circumstances rotate them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator after a brief timeout must not rotate them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator, after a brief timeout, must not rotate them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator is prohibited by policy from rotating them. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation and the outgoing Driver rotates independently. Follow ${ROUTE}.`,
    `- The Coordinator leads Stream Driver rotation. The Coordinator under no circumstances rotates them. Follow ${ROUTE}.`]) {
    expect(rotationRoute(withItem(control)), control).toBe(false);
  }
});

test('repairs: watch transfers stay user-requested except a Coordinator Driver rotation', () => {
  const watch = plain('skills/axstack-watch/SKILL.md');
  const user = [/transfer ownership/i, /only when the user explicitly requests it/i];
  checkRule(watch, (t) => requires(t, ...user),
    'Only when the user explicitly requests it, transfer ownership through the runtime-owned T3 transfer route.',
    [[/only when the user explicitly requests it/i, 'whenever convenient']], user);
  const rotation = [/Under a Coordinator/i, /Stream Driver rotation/i, /(?:hands over|transfers) (?:its )?(?:PR )?watches/i, /only through/i, /Stream rotation/];
  checkRule(watch, (t) => requires(t, ...rotation),
    'Under a Coordinator, a Stream Driver rotation hands over PR watches only through Stream rotation.',
    [[/only through/i, 'outside']], rotation);
  expect(read('skills/axstack-watch/SKILL.md')).toContain('(../axstack/references/coordinator-runtime.md#stream-rotation)');
});
