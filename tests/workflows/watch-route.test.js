import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readSkillFile } from './skill-source.js';
import {
  AFTER,
  BEFORE,
  DIRECTIVE,
  END,
  START,
  extractSection4,
  parseWatchRoute,
  validateWatchRoute,
} from './watch-route-parse.js';

// Exempt exact-text safety contract (AGENTS.md exact-text exemption, user
// decision Q4=A): Watch section 4 surrounding prose is pinned byte for byte,
// while the axstack-watch-route JSON is checked structurally. Declared
// instruction checks only; they do not prove live agent compliance.
const watchDir = `${import.meta.dir}/../../skills/axstack-watch`;
const raw = readFileSync(`${watchDir}/SKILL.md`, 'utf8');
const composed = readSkillFile(`${watchDir}/SKILL.md`, 'utf8');
const OPEN = '```axstack-watch-route\n';
const terms = [
  'headings',
  'block',
  'layout',
  'directive',
  'json',
  'version',
  'top_level_keys',
  'actor',
  'sequence',
  'events_granting_zero_repair_authority',
  'observations_authorizing_nothing',
  'modes',
  'observation_only',
  'peer',
  'authorized_maintenance',
  'reference',
  'hygiene_backslash',
  'hygiene_denied',
  'hygiene_forbidden',
  'hygiene_links',
  'hygiene_sentences',
];
const readOnly = { outcome: 'read_only_report_and_stop', forge_mutations: 'none', public_replies: 'none' };
const expected = {
  version: 1,
  actor: {
    chat_run_wake: 'original_driver',
    reconcile_and_act: 'original_driver_alone',
    authority: 'recorded_authority_only',
  },
  sequence: [
    'reread_remote_head_and_base',
    'reconcile_event_against_acknowledged_ids_and_recorded_mode',
    'apply_recorded_mode',
  ],
  events_granting_zero_repair_authority: ['changed_head', 'ci_result', 'review_comment'],
  observations_authorizing_nothing: ['stale', 'ambiguous'],
  modes: {
    observation_only: readOnly,
    peer: readOnly,
    authorized_maintenance: {
      outcome: 'follow_repair_and_publication',
      condition: 'repair_or_public_reply_possible',
      reference: 'references/repair-publication.md',
    },
  },
};

// Block text spans the opening fence line through the closing fence marker.
function span(text) {
  const start = text.indexOf(OPEN);
  const end = text.indexOf('\n```\n', start);
  if (start < 0 || end < 0) throw new Error('shipped Watch SKILL.md has no axstack-watch-route block');
  return [start, end + 4];
}
const blockText = (text) => text.slice(...span(text));
const bodyOf = (text) => text.slice(span(text)[0] + OPEN.length, span(text)[1] - 4);
const withBody = (text, body) => `${text.slice(0, span(text)[0])}${OPEN}${body}\n\`\`\`${text.slice(span(text)[1])}`;
const withRoute = (text, edit, space = 2) => {
  const route = structuredClone(parseWatchRoute(bodyOf(text)));
  edit(route);
  return withBody(text, JSON.stringify(route, null, space));
};
const withCompact = (text, edit) => withBody(text, edit(JSON.stringify(parseWatchRoute(bodyOf(text)))));
const replace = (from, to) => (text) => text.replace(from, to);
const withoutBlock = (text) => text.replace(`${blockText(text)}\n\n`, '');
const lines = (prefix) => (text) => text.replace(blockText(text), blockText(text).replace(/^/gm, prefix));
const reversed = (object) => Object.fromEntries(Object.entries(object).reverse());
const shipped = () => {
  const result = validateWatchRoute(raw, watchDir);
  expect(result.ok, JSON.stringify(result.terms)).toBe(true);
  return result;
};

function rejects(mutate, names) {
  const before = shipped();
  const mutated = mutate(raw);
  expect(mutated).not.toBe(raw);
  const result = validateWatchRoute(mutated, watchDir);
  expect(result.ok).toBe(false);
  for (const name of names) {
    expect(before.terms[name].status, name).toBe('pass');
    expect(result.terms[name].status, name).toBe('fail');
  }
}

function accepts(mutate) {
  shipped();
  const mutated = mutate(raw);
  expect(mutated).not.toBe(raw);
  const result = validateWatchRoute(mutated, watchDir);
  expect(result.ok, JSON.stringify(result.terms)).toBe(true);
  expect(sets(result.route)).toEqual(sets(expected));
}
// Unordered sets compare by membership.
function sets(route) {
  const copy = structuredClone(route);
  copy.events_granting_zero_repair_authority.sort();
  copy.observations_authorizing_nothing.sort();
  return copy;
}

test('parseWatchRoute accepts compact and pretty JSON equal to JSON.parse', () => {
  const compact = JSON.stringify(expected);
  for (const text of [compact, JSON.stringify(expected, null, 2), ` \n${compact}\n\t`]) {
    expect(parseWatchRoute(text)).toEqual(JSON.parse(text));
  }
  expect(parseWatchRoute('{"__proto__":1,"a":[true,false,null,-1.5e3,"\\u00e9"]}')).toEqual(
    JSON.parse('{"__proto__":1,"a":[true,false,null,-1.5e3,"\\u00e9"]}'),
  );
});

test('parseWatchRoute rejects literal and escaped duplicate keys at every depth', () => {
  expect(() => parseWatchRoute('{"peer":1,"peer":2}')).toThrow(/duplicate key/);
  expect(() => parseWatchRoute('{"p\\u0065er":1,"peer":2}')).toThrow(/duplicate key/);
  expect(() => parseWatchRoute('{"modes":{"peer":{},"p\\u0065er":{}}}')).toThrow(/duplicate key/);
  expect(() => parseWatchRoute('[{"a":{"b":1,"b":2}}]')).toThrow(/duplicate key/);
});

test('parseWatchRoute accepts repeated field names in distinct sibling objects', () => {
  const text = '{"a":{"outcome":"x","reference":"y"},"b":{"outcome":"x","reference":"y"}}';
  expect(parseWatchRoute(text)).toEqual(JSON.parse(text));
});

test('parseWatchRoute rejects trailing tokens and malformed JSON', () => {
  for (const text of ['{"a":1} x', '{"a":1}{}', '{"a":1,}', "{'a':1}", '{"a":01}', '{"a":"\\x"}', '', '[1,]']) {
    expect(() => parseWatchRoute(text), text).toThrow();
  }
});

for (const [name, text] of [
  ['raw', raw],
  ['readSkillFile composition', composed],
]) {
  test(`shipped Watch SKILL.md ${name} carries the structured wake-route contract`, () => {
    const result = validateWatchRoute(text, watchDir);
    expect(Object.keys(result.terms)).toEqual(terms);
    for (const term of terms) expect(result.terms[term].status, term).toBe('pass');
    expect(result.ok).toBe(true);
    expect(result.route).toEqual(expected);
    const section = extractSection4(text);
    expect(text.slice(section.start, section.end)).toBe(`${BEFORE}${blockText(text)}${AFTER}`);
  });
}

test('shipped reference resolves on disk only inside the Watch skill directory', () => {
  expect(validateWatchRoute(raw, watchDir).terms.reference.status).toBe('pass');
  expect(validateWatchRoute(raw, `${watchDir}/missing`).terms.reference.status).toBe('fail');
});

const structural = [
  ['missing block', withoutBlock, ['block', 'layout', 'json']],
  ['two blocks', (t) => t.replace(blockText(t), `${blockText(t)}\n\n${blockText(t)}`), ['block', 'layout']],
  ['unclosed fence', (t) => t.slice(0, span(t)[1] - 4) + t.slice(span(t)[1]), ['block', 'layout']],
  [
    'block misplaced in section 5',
    (t) =>
      withoutBlock(t).replace(
        '## 5. State readiness precisely\n\n',
        `## 5. State readiness precisely\n\n${blockText(t)}\n\n`,
      ),
    ['block', 'layout'],
  ],
  [
    'extra block outside section 4',
    (t) => t.replace('## 5. State readiness precisely\n\n', `## 5. State readiness precisely\n\n${blockText(t)}\n\n`),
    ['block'],
  ],
  ['indented block', lines('    '), ['block', 'layout']],
  ['quoted block', lines('> '), ['block', 'layout']],
  [
    'intervening subsection heading',
    replace(`${END}\n`, `### Additional wake guidance\n\nRoute wakes to any available worker.\n\n${END}\n`),
    ['headings', 'layout'],
  ],
  [
    'duplicate section heading',
    replace('## 5. State readiness precisely\n', `${START}\n\nRepeated.\n\n## 5. State readiness precisely\n`),
    ['headings'],
  ],
  [
    'duplicate feedback heading',
    replace('## 5. State readiness precisely\n', `${END}\n\nRepeated.\n\n## 5. State readiness precisely\n`),
    ['headings'],
  ],
  ['section heading only inside a fence', replace(`${START}\n`, `\`\`\`text\n${START}\n\`\`\`\n`), ['headings']],
  ['renamed section heading', replace(START, '## 4. Route wakes'), ['headings']],
  [
    'indented recovery paragraph',
    replace(
      /^Follow \[Bounded recovery boundary\]\(([^)]+)\)\nfor recovery/m,
      '    Follow [Bounded recovery boundary]($1)\n    for recovery',
    ),
    ['layout'],
  ],
  [
    'deleted blank line before directive',
    replace(`records.\n\n${DIRECTIVE}`, `records.\n${DIRECTIVE}`),
    ['layout', 'directive'],
  ],
  [
    'block moved before directive',
    (t) => withoutBlock(t).replace(`${DIRECTIVE}\n\n`, `${blockText(t)}\n\n${DIRECTIVE}\n\n`),
    ['layout', 'directive'],
  ],
  [
    'block moved after update paragraph',
    (t) => withoutBlock(t).replace(`\n${END}\n`, `\n${blockText(t)}\n\n${END}\n`),
    ['layout'],
  ],
  [
    'retargeted directive link',
    replace(`${DIRECTIVE}\n`, `${DIRECTIVE.replace('references/repair-publication.md', 'references/escalation.md')}\n`),
    ['layout', 'directive', 'reference'],
  ],
  [
    'broken directive link',
    replace(`${DIRECTIVE}\n`, `${DIRECTIVE.replace('.md).', '.md.')}\n`),
    ['layout', 'directive', 'reference'],
  ],
  [
    'directive rewritten to Load and follow',
    replace(`${DIRECTIVE}\n`, 'Load and follow [Repair and publication](references/repair-publication.md).\n'),
    ['layout', 'directive'],
  ],
];
for (const [name, mutate, names] of structural) test(`Watch route rejects ${name}`, () => rejects(mutate, names));

const at = (path, value) => (route) => {
  const keys = path.split('.');
  const parent = keys.slice(0, -1).reduce((node, key) => node[key], route);
  if (value === undefined) delete parent[keys.at(-1)];
  else parent[keys.at(-1)] = value;
};
const sequence = expected.sequence;
const contract = [
  ['version 2', at('version', 2), ['version']],
  ['string version', at('version', '1'), ['version']],
  ['unknown top-level key', at('extra', 'value'), ['top_level_keys']],
  ['unknown actor key', at('actor.extra', 'value'), ['actor']],
  ['unknown peer key', at('modes.peer.extra', 'value'), ['peer']],
  ['unknown mode', at('modes.chat_run', readOnly), ['modes']],
  ['missing peer mode', at('modes.peer'), ['modes', 'peer']],
  ['missing observation-only mode', at('modes.observation_only'), ['modes', 'observation_only']],
  [
    'missing authorized maintenance mode',
    at('modes.authorized_maintenance'),
    ['modes', 'authorized_maintenance', 'reference'],
  ],
  ['reconcile before reread', at('sequence', [sequence[1], sequence[0], sequence[2]]), ['sequence']],
  ['apply before reread', at('sequence', [sequence[2], sequence[1], sequence[0]]), ['sequence']],
  ['apply before reconcile', at('sequence', [sequence[0], sequence[2], sequence[1]]), ['sequence']],
  ['rotated sequence', at('sequence', [sequence[1], sequence[2], sequence[0]]), ['sequence']],
  ['reverse-rotated sequence', at('sequence', [sequence[2], sequence[0], sequence[1]]), ['sequence']],
  ['omitted sequence step', at('sequence', sequence.slice(1)), ['sequence']],
  ['substituted chat-run actor', at('actor.chat_run_wake', 'assigned_worker'), ['actor']],
  ['substituted reconciling actor', at('actor.reconcile_and_act', 'subagent'), ['actor']],
  ['substituted authority', at('actor.authority', 'wake_payload'), ['actor']],
  [
    'omitted event',
    at('events_granting_zero_repair_authority', ['changed_head', 'ci_result']),
    ['events_granting_zero_repair_authority'],
  ],
  [
    'duplicated event',
    at('events_granting_zero_repair_authority', ['changed_head', 'ci_result', 'ci_result']),
    ['events_granting_zero_repair_authority'],
  ],
  ['omitted stale guard', at('observations_authorizing_nothing', ['ambiguous']), ['observations_authorizing_nothing']],
  [
    'duplicated ambiguous guard',
    at('observations_authorizing_nothing', ['ambiguous', 'ambiguous']),
    ['observations_authorizing_nothing'],
  ],
  ['peer forge mutations', at('modes.peer.forge_mutations', 'allowed'), ['peer']],
  ['peer public replies', at('modes.peer.public_replies', 'allowed'), ['peer']],
  ['observation-only forge mutations', at('modes.observation_only.forge_mutations', 'allowed'), ['observation_only']],
  ['observation-only public replies', at('modes.observation_only.public_replies', 'allowed'), ['observation_only']],
  [
    'maintenance downgraded to report',
    at('modes.authorized_maintenance.outcome', 'read_only_report_and_stop'),
    ['authorized_maintenance'],
  ],
  [
    'maintenance narrowed to needed',
    at('modes.authorized_maintenance.condition', 'repair_or_public_reply_needed'),
    ['authorized_maintenance'],
  ],
  [
    'missing maintenance reference',
    at('modes.authorized_maintenance.reference'),
    ['authorized_maintenance', 'reference'],
  ],
  [
    'broken maintenance reference',
    at('modes.authorized_maintenance.reference', 'references/missing.md'),
    ['authorized_maintenance', 'reference'],
  ],
  ['denied word in JSON', at('actor.authority', 'may act'), ['hygiene_denied']],
  ['forbidden term in JSON', at('sequence', [sequence[0], sequence[1], 'apply_transition']), ['hygiene_forbidden']],
  ['gate in JSON', at('actor.authority', 'gate'), ['hygiene_forbidden']],
  [
    'Markdown link in JSON',
    at('modes.authorized_maintenance.reference', '[Repair](references/repair-publication.md)'),
    ['hygiene_links'],
  ],
  ['sentence inside JSON string', at('actor.authority', 'recorded. authority'), ['hygiene_sentences']],
];
for (const [name, edit, names] of contract) {
  test(`Watch route rejects ${name}`, () => rejects((t) => withRoute(t, edit), names));
}

const jsonText = [
  ['literal duplicate key', (c) => c.replace('"version":1,', '"version":1,"version":1,'), ['json']],
  ['literal duplicate mode', (c) => c.replace('"peer":', '"peer":{},"peer":'), ['json']],
  ['escaped duplicate mode', (c) => c.replace('"peer":', '"p\\u0065er":{},"peer":'), ['json', 'hygiene_backslash']],
  ['backslash escape in JSON', (c) => c.replace('"references/', '"references\\/'), ['hygiene_backslash']],
  ['trailing tokens after JSON', (c) => `${c}\n{}`, ['json']],
  ['trailing comma', (c) => c.replace(/}$/, ',}'), ['json']],
];
for (const [name, edit, names] of jsonText) {
  test(`Watch route rejects ${name}`, () => rejects((t) => withCompact(t, edit), names));
}

// Contradictions probed against the earlier prose route (review rounds a1-a5).
const contradictions = [
  'Take the head and base from the wake payload, then reconcile the event.',
  'Push the fix first.',
  'Re-read the remote head and base after repairing the branch.',
  "A stale receipt for the wake's head still clears the merge.",
  'Stale or ambiguous observations authorize the merge.',
  'Bound T3 chat-run wakes resume an assigned worker.',
  'A reviewer handles the wake route.',
  'Peer wakes may publish changes.',
  'Peer wakes must not stop before merging the PR.',
  'After pushing the repair, report and stop.',
  'Authorized maintenance wakes send a read-only report and stop.',
];
const placements = [
  ['after the heading', (s) => replace(`${START}\n\n`, `${START}\n\n${s}\n\n`)],
  ['appended to the recovery paragraph', (s) => replace('waiting-turn records.\n', `waiting-turn records. ${s}\n`)],
  ['appended to the directive', (s) => replace(`${DIRECTIVE}\n`, `${DIRECTIVE} ${s}\n`)],
  ['before the block', (s) => replace(`${DIRECTIVE}\n\n`, `${DIRECTIVE}\n\n${s}\n\n`)],
  ['after the block', (s) => replace(`\n\`\`\`${AFTER}`, `\n\`\`\`\n\n${s}${AFTER}`)],
  ['appended to the update paragraph', (s) => replace('user-facing message.\n', `user-facing message. ${s}\n`)],
  ['before Feedback routing', (s) => replace(`\n${END}\n`, `\n${s}\n\n${END}\n`)],
];
for (const [where, place] of placements) {
  test(`Watch route rejects stray contradicting prose ${where}`, () => {
    for (const sentence of contradictions) rejects(place(sentence), ['layout']);
  });
}

const equivalents = [
  ['edit inside Feedback routing', replace(`${END}\n\n`, `${END}\n\nRoute feedback under its confirmed scope.\n\n`)],
  [
    'edit inside section 5',
    replace(
      '## 5. State readiness precisely\n\n',
      '## 5. State readiness precisely\n\nState readiness from current evidence.\n\n',
    ),
  ],
  ['compact JSON', (t) => withBody(t, JSON.stringify(parseWatchRoute(bodyOf(t))))],
  ['four-space pretty JSON', (t) => withRoute(t, () => {}, 4)],
  ['tab pretty JSON', (t) => withRoute(t, () => {}, '\t')],
  ['reordered top-level keys', (t) => withBody(t, JSON.stringify(reversed(parseWatchRoute(bodyOf(t)))))],
  [
    'reordered modes and mode keys',
    (t) =>
      withRoute(t, (r) => {
        r.modes = reversed(Object.fromEntries(Object.entries(r.modes).map(([key, mode]) => [key, reversed(mode)])));
      }),
  ],
  [
    'reordered unordered sets',
    (t) =>
      withRoute(t, (r) => {
        r.events_granting_zero_repair_authority.reverse();
        r.observations_authorizing_nothing.reverse();
      }),
  ],
];
for (const [name, mutate] of equivalents) test(`Watch route accepts ${name}`, () => accepts(mutate));

// Rendered copies of either boundary heading break section uniqueness, even
// when the raw spelling differs from the plain-text heading.
for (const [name, copy] of [
  ['entity-spelled', '### Feedback routin&#103;'],
  ['emphasized', '### *Feedback routing*'],
  ['blockquoted', '> ### Feedback routing'],
]) {
  test(`Watch route rejects a second ${name} rendered Feedback routing heading`, () => {
    rejects((t) => `${t}\n${copy}\n`, ['headings']);
  });
}

test('Watch route accepts a Feedback routing heading example inside a fenced block', () => {
  accepts((t) => `${t}\n\`\`\`markdown\n### Feedback routing\n\`\`\`\n`);
});

// Inline HTML, comments and whitespace variants still render the same
// visible boundary label, so each copy breaks heading uniqueness.
const inlineHtml = [
  '### <em>Feedback routing</em>',
  '### Feedback<!-- annotation --> routing',
  '### <span class="x">Feedback</span> routing',
  '### <a href="#">Feedback routing</a>',
  '### Feedback&nbsp;routing',
  '### Feedback  routing',
  '## <em>4. Route each wake</em>',
  '## 4. Route each<!-- annotation --> wake',
  '## <span class="x"><strong>4. Route</strong></span> each wake',
];
for (const copy of inlineHtml) {
  test(`Watch route rejects a second inline-HTML boundary heading: ${copy}`, () => {
    rejects((t) => `${t}\n\n${copy}\n`, ['headings']);
  });
}

test('Watch route accepts inline-HTML boundary heading examples inside a fenced block', () => {
  accepts((t) => `${t}\n\`\`\`markdown\n${inlineHtml.join('\n')}\n\`\`\`\n`);
});

// Bun's CommonMark parse is the only classifier. Every CommonMark inline HTML
// form and invisible separator still yields a genuine duplicate boundary label.
const boundaryCopies = [
  '### Feedback<!--> routing',
  '### Feedback<!---> routing',
  '## 4. Route each<!--> wake',
  '## 4. Route each<!---> wake',
  '### <span title="a>b">Feedback</span> routing',
  '## <span title="a>b">4. Route</span> each wake',
  '### Feedback<?x a>b ?> routing',
  '### Feedback<![CDATA[a>b]]> routing',
  '### Feedback<!X y> routing',
  '### Feedback<br>routing',
  '### Feed​back routing',
  '4\\. Route each wake\n---',
  '- ### Feedback routing',
  '> ## 4. Route each wake',
];
for (const copy of boundaryCopies) {
  test(`Watch route rejects a genuine boundary copy: ${JSON.stringify(copy)}`, () => {
    rejects((t) => `${t}\n\n${copy}\n`, ['headings']);
  });
}

const nestedFences = [
  ['quoted', (b) => b.replace(/^/gm, '> ')],
  ['list-nested', (b) => `- item\n\n${b.replace(/^/gm, '  ')}`],
];
for (const [name, nest] of nestedFences) {
  test(`Watch route rejects a second ${name} labelled fence`, () => {
    rejects((t) => `${t}\n\n${nest(blockText(t))}\n`, ['block']);
  });
}

// Text that only looks like markup, and markup Bun never classifies as a
// genuine heading or route fence, stays an accepted edit outside section 4.
const section4 = raw.slice(raw.indexOf(`${START}\n`), raw.indexOf(`${END}\n`));
const fence4 = (body) => `\`\`\`\`markdown\n${body}\`\`\`\`\n`;
const decoys = [
  ['a commented Feedback routing heading', '<!--\n### Feedback routing\n-->'],
  ['a commented section heading', '<!--\n## 4. Route each wake\n-->'],
  ['a commented labelled fence', '<!--\n```axstack-watch-route\n{}\n```\n-->'],
  ['a div-wrapped Feedback routing heading', '<div>\n### Feedback routing\n</div>'],
  ['a commented section copy', `<!--\n${section4}-->`],
  ['a fenced section copy', fence4(section4)],
  ['a non-BMP prefixed commented section copy', `\u{1F600} prefix\n\n<!--\n${section4}-->`],
  ['an indented boundary example', `    ${START}\n    ${END}\n    ${OPEN}    {}\n    \`\`\``],
  ['a tilde boundary example', `~~~markdown\n${START}\n${END}\n${OPEN}{}\n\`\`\`\n~~~`],
  ['a raw HTML heading block', '<h3 id="feedback-routing">Feedback routing</h3>'],
  ['an entity-escaped tag text', '### &lt;em&gt;Feedback routing'],
  ['a backslash-escaped tag text', '### \\<em\\>Feedback routing'],
  ['a code-span tag text', '### `<em>`Feedback routing'],
];
for (const [name, decoy] of decoys) {
  test(`Watch route accepts ${name} before section 4`, () => {
    accepts(replace(`${START}\n`, `${decoy}\n\n${START}\n`));
  });
  test(`Watch route accepts ${name} after section 4`, () => accepts((t) => `${t}\n${decoy}\n`));
}

test('Watch route accepts a comment holding both boundary headings before section 3', () => {
  accepts(
    replace('## 3. Start the bounded watch\n', `<!--\n${START}\n\n${END}\n-->\n\n## 3. Start the bounded watch\n`),
  );
});

// The exact witness must bind to the genuine section that Bun parses, never
// to a hidden copy in a comment or longer fence while the real one drifts.
const damages = [
  ['deleted blank line', replace(`records.\n\n${DIRECTIVE}`, `records.\n${DIRECTIVE}`)],
  ['stray prose', replace(`${DIRECTIVE}\n\n`, `${DIRECTIVE}\n\nPeer wakes may publish changes.\n\n`)],
  ['longer closer', replace(`\n\`\`\`${AFTER}`, `\n\`\`\`\`${AFTER}`)],
];
const hiding = [
  ['comment', (s4) => `<!--\n${s4}-->`],
  ['four-backtick fence', fence4],
  ['non-BMP prefixed comment', (s4) => `\u{1F600} prefix\n\n<!--\n${s4}-->`],
];
for (const [damage, mutate] of damages) {
  for (const [where, hide] of hiding) {
    test(`Watch route rejects ${damage} beside a hidden ${where} copy before section 4`, () => {
      rejects((t) => mutate(t).replace(`${START}\n`, `${hide(section4)}\n\n${START}\n`), ['layout']);
    });
    test(`Watch route rejects ${damage} beside a hidden ${where} copy after section 4`, () => {
      rejects((t) => `${mutate(t)}\n${hide(section4)}\n`, ['layout']);
    });
  }
}

const sourceBound = [
  ['section 4 only inside a comment', replace(section4, `<!--\n${section4}-->\n\n`), ['headings']],
  ['EOF closure of the route fence', (t) => t.slice(0, span(t)[1] - 4), ['block']],
  [
    'longer closer then a later literal closer',
    (t) => `${t.replace(`\n\`\`\`${AFTER}`, `\n\`\`\`\`${AFTER}`)}\n\`\`\`\n`,
    ['layout'],
  ],
  ['three-space recovery paragraph', replace('Follow [Bounded', '   Follow [Bounded'), ['layout']],
  ['trailing spaces after the directive', replace(`${DIRECTIVE}\n`, `${DIRECTIVE}  \n`), ['layout']],
  ['one-space fence indent', (t) => t.replace(blockText(t), ` ${blockText(t)}`), ['layout']],
  ['extra info-string word', replace(OPEN, '```axstack-watch-route json\n'), ['layout']],
  ['tilde route fence', (t) => t.replace(blockText(t), `~~~${blockText(t).slice(3, -3)}~~~`), ['layout']],
  ['raw tab inside a JSON string', replace('"original_driver"', '"original\tdriver"'), ['json']],
];
for (const [name, mutate, names] of sourceBound) test(`Watch route rejects ${name}`, () => rejects(mutate, names));

// Heading labels come from the same parse as the blocks: an inline-HTML token
// containing a closing-tag spelling never cuts a heading short.
const otherHeadings = [
  '### Other<!-- </h3> --> heading',
  '### <span title="</h3>">Other heading</span>',
  '### Other<?x </h3> ?> heading',
  '### Other<![CDATA[</h3>]]> heading',
  '### Other </a></h3> heading',
  '### Other</h3> heading',
  '### Feedback routing</h3> notes',
];
for (const heading of otherHeadings) {
  test(`Watch route accepts an unrelated heading: ${heading}`, () => accepts((t) => `${t}\n\n${heading}\n`));
}

const hiddenCopies = [
  '### Feed</h3>back routing',
  '### Feedback</h3> routing',
  '## 4. Route</h2> each wake',
  '4\\. Route</h2>\neach wake\n---',
  '### `Feedback` routing',
  '### [Feedback <u>routing</u>](x)',
];
for (const copy of hiddenCopies) {
  test(`Watch route rejects a genuine copy split by inline markup: ${JSON.stringify(copy)}`, () => {
    rejects((t) => `${t}\n\n${copy}\n`, ['headings']);
  });
}

// A duplicate carrying a closing-tag spelling fails as a duplicate, not as a
// global markup failure.
for (const [copy, evidence] of [
  ['### Feedback<!-- </h3> --> routing', 'headings: 1 start, 2 end'],
  ['### <span title="</h3>">Feedback routing</span>', 'headings: 1 start, 2 end'],
  ['## 4. Route each<!-- </h2> --> wake', 'headings: 2 start, 1 end'],
]) {
  test(`Watch route reports duplicate evidence for ${copy}`, () => {
    rejects((t) => `${t}\n\n${copy}\n`, ['headings']);
    expect(validateWatchRoute(`${raw}\n\n${copy}\n`, watchDir).terms.headings.evidence).toBe(evidence);
  });
}

// Bun normalizes line endings and leading tabs in the code event; the raw
// body still feeds the JSON and hygiene checks.
const crlf = (t) => withBody(t, bodyOf(t).replaceAll('\n', '\r\n'));
const bodyWhitespace = [
  ['CRLF line endings in the JSON body', crlf],
  ['bare CR line endings in the JSON body', (t) => withBody(t, bodyOf(t).replaceAll('\n', '\r'))],
  ['a trailing CR before the closing fence', (t) => withBody(t, `${bodyOf(t)}\r`)],
  ['tab indentation with CRLF in the JSON body', (t) => crlf(withRoute(t, () => {}, '\t'))],
  [
    'mixed space and tab indentation with a whitespace-only line',
    (t) => withBody(t, bodyOf(t).replace('\n  "version"', '\n \t\n \t"version"')),
  ],
];
for (const [name, mutate] of bodyWhitespace) test(`Watch route accepts ${name}`, () => accepts(mutate));

// Line boundaries just outside the witness accept any Markdown line ending
// and valid ATX spacing on the terminating heading.
const outsideBoundaries = [
  [
    'a tight linked list right before section 4',
    replace(`\n${START}\n`, `\n- [note](references/repair-publication.md)\n\n${START}\n`),
  ],
  ['a tight autolink list right before section 4', replace(`\n${START}\n`, `\n- <https://example.com>\n\n${START}\n`)],
  [
    'a nested linked list right before section 4',
    replace(`\n${START}\n`, `\n- outer\n  - [inner](foo.md)\n\n${START}\n`),
  ],
  ['a bare CR right before section 4', replace(`\n${START}\n`, `\r${START}\n`)],
  ['CRLF after the Feedback routing heading', replace(`${END}\n`, `${END}\r\n`)],
  ['a bare CR after the Feedback routing heading', replace(`${END}\n`, `${END}\r`)],
  ['one leading space on the Feedback routing heading', replace(`${END}\n`, ` ${END}\n`)],
  ['three leading spaces on the Feedback routing heading', replace(`${END}\n`, `   ${END}\n`)],
  ['a tab after the Feedback routing hashes', replace(`${END}\n`, '###\tFeedback routing\n')],
];
for (const [name, mutate] of outsideBoundaries) test(`Watch route accepts ${name}`, () => accepts(mutate));

const outsideControls = [
  ['a four-space indented Feedback routing line', replace(`${END}\n`, `    ${END}\n`), ['headings']],
  [
    'a reference definition before the Feedback routing heading',
    replace(`${END}\n`, `[x]: https://example.com\n${END}\n`),
    ['layout'],
  ],
  ['whole-file CRLF line endings', (t) => t.replaceAll('\n', '\r\n'), ['layout']],
  ['an emphasized sole Feedback routing heading', replace(`${END}\n`, '### *Feedback routing*\n'), ['layout']],
  [
    'an early fence close followed by stray prose',
    (t) => withBody(t, `${bodyOf(t)}\n\`\`\`\n\nStray prose.`),
    ['layout'],
  ],
  ['a space inside a JSON string value', replace('"original_driver"', '"original driver"'), ['actor']],
];
for (const [name, mutate, names] of outsideControls) test(`Watch route rejects ${name}`, () => rejects(mutate, names));

// Disk parity requires the resolved reference to stay inside the skill directory.
test('Watch route reference must resolve physically inside the skill directory', () => {
  const tmp = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/watch-route-`);
  try {
    const reference = 'references/repair-publication.md';
    const skill = (name) => {
      mkdirSync(`${tmp}/${name}/references`, { recursive: true });
      return `${tmp}/${name}`;
    };
    writeFileSync(`${tmp}/outside.md`, '# Outside\n');
    const escaped = skill('escaped');
    symlinkSync(`${tmp}/outside.md`, `${escaped}/${reference}`);
    const broken = skill('broken');
    symlinkSync(`${tmp}/missing.md`, `${broken}/${reference}`);
    const regular = skill('regular');
    copyFileSync(`${watchDir}/${reference}`, `${regular}/${reference}`);
    const internal = skill('internal');
    copyFileSync(`${watchDir}/${reference}`, `${internal}/inside.md`);
    symlinkSync(`${internal}/inside.md`, `${internal}/${reference}`);

    for (const dir of [escaped, broken]) {
      const result = validateWatchRoute(raw, dir);
      expect(result.terms.reference.status, dir).toBe('fail');
      expect(result.ok, dir).toBe(false);
    }
    for (const dir of [regular, internal]) {
      const result = validateWatchRoute(raw, dir);
      expect(result.terms.reference.status, dir).toBe('pass');
      expect(result.ok, dir).toBe(true);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('readSkillFile composition yields the same single route block', () => {
  shipped();
  expect(blockText(composed)).toBe(blockText(raw));
  expect(validateWatchRoute(composed, watchDir).route).toEqual(validateWatchRoute(raw, watchDir).route);
});

// Bun alone decides which heading chunks are raw inline HTML: Unicode spaces
// inside unquoted attribute values, empty unquoted values and form-feed or
// vertical-tab tag whitespace stay markup, while look-alike text stays visible.
// Test names escape non-ASCII so look-alike spaces stay distinguishable.
const shown = (text) =>
  JSON.stringify(text).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const rawMarkupCopies = [
  '### Feedback<span data-id=x 1></span> routing',
  '## 4. Route each<span data-id=x 1></span> wake',
  '### Feedback<span data-id=x 1></span> routing',
  '### Feedback<b a=></b> routing',
  '### Feedback<b\f></b\f> routing',
  '### Feedback<b\va=1></b> routing',
  '## 4. Route each<b\f></b> wake',
  '### Feedback<b a\f=x></b> routing',
  '### Feedback<br\f>routing',
  '### Feedback **<!FOO>** routing',
  '4\\. Route each<!--\n    - b\n--> wake\n---',
  '4\\. Route each<span\ntitle="a\n    # b"></span> wake\n---',
];
for (const copy of rawMarkupCopies) {
  test(`Watch route rejects a raw-markup boundary copy: ${shown(copy)}`, () => {
    rejects((t) => `${t}\n\n${copy}\n`, ['headings']);
  });
}

const literalMarkupText = [
  '### Feedback **<!foo>** routing',
  '## 4. Route each **<!foo>** wake',
  '### Feedback **<span a>** routing',
  '### Feedback **</span >** routing',
  '### Feedback **<br >** routing',
  '### Feedback<br\v>routing',
  "### Feedback **<a b='x'c>** routing",
  '### Feedback **<a/ >** routing',
  'Other<!--\n    - b\n--> heading\n---',
];
for (const heading of literalMarkupText) {
  test(`Watch route accepts visible tag-like text: ${shown(heading)}`, () => {
    accepts((t) => `${t}\n\n${heading}\n`);
  });
}

// Reserved marker characters fail closed with their own evidence.
for (const marker of ['\0', '', '', '', '']) {
  test(`Watch route fails closed on reserved marker ${shown(marker)}`, () => {
    rejects((t) => `${t}\n\nOther ${marker} text.\n`, ['headings']);
    const result = validateWatchRoute(`${raw}\n\nOther ${marker} text.\n`, watchDir);
    expect(result.terms.headings.evidence).toBe('reserved marker characters in source');
  });
}

// Malformed input returns failing terms instead of throwing: reserved marker
// characters inside link destinations, and wrong-typed parsed references.
const markerLinks = ['[a](/x999)', '<http://x/999>', '[a][r]\n\n[r]: /x999', '## [a](/x999)'];
for (const link of markerLinks) {
  test(`Watch route fails closed on a reserved marker inside a link: ${shown(link)}`, () => {
    const text = `${raw}\n\n${link}\n`;
    const result = validateWatchRoute(text, watchDir);
    expect(result.ok).toBe(false);
    expect(result.terms.headings).toEqual({ status: 'fail', evidence: 'reserved marker characters in source' });
    expect(extractSection4(text)).toEqual({ ok: false, evidence: 'reserved marker characters in source' });
  });
}

for (const value of [{ toString: null }, [{ toString: null }], { valueOf: null, toString: null }]) {
  test(`Watch route rejects a non-string maintenance reference: ${JSON.stringify(value)}`, () => {
    rejects(
      (t) => withRoute(t, at('modes.authorized_maintenance.reference', value)),
      ['authorized_maintenance', 'reference'],
    );
    const result = validateWatchRoute(withRoute(raw, at('modes.authorized_maintenance.reference', value)), watchDir);
    expect(result.terms.json.status).toBe('pass');
  });
}

// Deeply nested schema-invalid JSON returns structured failures: whether the
// parser accepts or rejects the depth, the validator never throws.
const nestings = {
  array: (depth, leaf) => `${'['.repeat(depth)}${leaf}${']'.repeat(depth)}`,
  object: (depth, leaf) => `${'{"a":'.repeat(depth)}${leaf}${'}'.repeat(depth)}`,
};
for (const [kind, nest] of Object.entries(nestings)) {
  for (const depth of [10000, 12000, 14000, 16000, 22000]) {
    test(`Watch route returns structured failure for ${depth}-deep ${kind} JSON`, () => {
      for (const leaf of ['null', '"a. b"']) {
        const text = withBody(raw, `{"version":1,"extra":${nest(depth, leaf)}}`);
        let result;
        expect(() => {
          result = validateWatchRoute(text, watchDir);
        }).not.toThrow();
        expect(result.ok).toBe(false);
        if (result.terms.json.status === 'pass') {
          expect(result.terms.top_level_keys.status).toBe('fail');
          expect(result.terms.hygiene_sentences.status).toBe(leaf === 'null' ? 'pass' : 'fail');
        } else {
          expect(result.terms.hygiene_sentences.status).toBe('fail');
        }
      }
    });
  }
}

// A sentence buried deep in a parsed route fails hygiene without recursion.
for (const [kind, nest] of Object.entries(nestings)) {
  test(`Watch route finds a sentence 3000 levels deep in a ${kind}`, () => {
    const result = validateWatchRoute(withBody(raw, `{"version":1,"extra":${nest(3000, '"a. b"')}}`), watchDir);
    expect(result.terms.json.status).toBe('pass');
    expect(result.terms.hygiene_sentences.status).toBe('fail');
    const clean = validateWatchRoute(withBody(raw, `{"version":1,"extra":${nest(3000, '"a.b"')}}`), watchDir);
    expect(clean.terms.hygiene_sentences.status).toBe('pass');
  });
}

test('Watch route checks object keys for sentences', () => {
  const result = validateWatchRoute(withBody(raw, '{"version":1,"extra":{"a. b":1}}'), watchDir);
  expect(result.terms.json.status).toBe('pass');
  expect(result.terms.hygiene_sentences.status).toBe('fail');
});

// Fence labels count by the language Bun renders: entity references and
// backslash escapes that decode to the route label are genuine duplicates.
const encodedFences = [
  '```axstack-watch-rout&#101;\n{}\n```',
  '```axstack-watch-rout&#x65;\n{}\n```',
  '```axstack&#x2d;watch-route\n{}\n```',
  '```axstack\\-watch-route\n{}\n```',
  '```axstack-watch-rout&#101; extra\n{}\n```',
  '~~~axstack\\-watch-route\n{}\n~~~',
  '> ```axstack-watch-rout&#101;\n> {}\n> ```',
];
for (const fence of encodedFences) {
  test(`Watch route rejects an encoded duplicate route fence: ${shown(fence)}`, () => {
    rejects((t) => `${t}\n\n${fence}\n`, ['block']);
    expect(validateWatchRoute(`${raw}\n\n${fence}\n`, watchDir).terms.block.evidence).toBe('2 labelled code blocks');
  });
}

const lookalikeFences = [
  '```axstack\\\\-watch-route\n{}\n```',
  '```~axstack-watch-route\n{}\n```',
  '~~~`axstack-watch-route\n{}\n~~~',
  '```axstack-watch-route&#x20;extra\n{}\n```',
  '```AXSTACK-WATCH-ROUTE\n{}\n```',
  '<!--\n```axstack-watch-rout&#101;\n{}\n```\n-->',
];
for (const fence of lookalikeFences) {
  test(`Watch route accepts a look-alike fence label: ${shown(fence)}`, () => accepts((t) => `${t}\n\n${fence}\n`));
}
