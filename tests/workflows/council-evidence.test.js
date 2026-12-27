import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as evidenceModule from '../../skills/axstack/scripts/council-evidence.js';

const check = (evidence, expected = {}) => evidenceModule.checkEvidence?.(evidence, expected);
const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const rule = 'Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.';
const BRIEF = rule + ' Question: choose the cache key. Source revision abc123. Acceptance: one write per path.';
const PACKET = rule + '\n## Proposal A\nUse the inode.\n## Proposal B\nUse the realpath.\n## Proposal C\nUse both.';

function valid() {
  const proposal = (label, lab, model, run) => ({ label, lab, model, effort: 'high', run, briefDigest: sha(BRIEF) });
  const judge = (lab, model, run, rank) => ({ lab, model, effort: 'high', run, packetDigest: sha(PACKET), rank,
    objections: [{ label: rank[2], evidence: 'src/cache.js:12 writes twice for an alias' }],
    strongestIdea: 'Resolve aliases once before hashing' });
  return {
    format: 'axstack-council-evidence/1', phase: 'spec', budget: false,
    briefDigest: sha(BRIEF), brief: BRIEF, packetDigest: sha(PACKET), packet: PACKET,
    proposals: [
      proposal('A', 'openai', 'gpt-6.3-astra', 'run-p1'),
      proposal('B', 'claude', 'claude-fable-5-2', 'run-p2'),
      proposal('C', 'google', 'gemini-4-neon', 'run-p3'),
    ],
    judges: [
      judge('openai', 'gpt-6.3-astra', 'run-j1', ['B', 'C', 'A']),
      judge('claude', 'claude-fable-5-2', 'run-j2', ['C', 'A', 'B']),
      judge('google', 'gemini-4-neon', 'run-j3', ['B', 'A', 'C']),
    ],
  };
}
const errors = (mutate, expected) => {
  const e = valid();
  mutate(e);
  const r = check(e, expected);
  expect(r?.action).toBe('held');
  return r.errors.join('\n');
};

test('complete evidence passes and tallies only outside-lab judgments', () => {
  const r = check(valid());
  expect(r).toMatchObject({ action: 'valid', phase: 'spec', budget: false, errors: [] });
  // A (openai): claude #2 and google #2 count, openai's own #3 is ignored.
  // B (claude): openai #1 and google #1 count. C (google): openai #2 and claude #1 count.
  expect(r.outsideLabPoints).toEqual({ A: 2, B: 4, C: 3 });
});

test('missing proposals or judgments hold', () => {
  expect(errors((e) => e.proposals.pop())).toMatch(/3 proposals/);
  expect(errors((e) => e.judges.pop())).toMatch(/3 judgments/);
  expect(errors((e) => { delete e.judges[1].rank; })).toMatch(/judge claude rank/);
  expect(errors((e) => { e.judges[0].strongestIdea = ''; })).toMatch(/strongest idea/);
  expect(errors((e) => { e.judges[0].objections = [{ label: 'A', evidence: '' }]; })).toMatch(/objection.*evidence/);
});

test('wrong or duplicate labs and models hold', () => {
  expect(errors((e) => { e.proposals[2].lab = 'openai'; })).toMatch(/duplicate proposal lab openai/);
  expect(errors((e) => { e.proposals[0].model = 'gpt-6.2-sol'; })).toMatch(/proposal openai.*gpt-6\.3-astra/);
  expect(errors((e) => { e.judges[2].model = 'gemini-4-hydrogen'; })).toMatch(/judge google.*gemini-4-neon/);
  expect(errors((e) => { e.judges[0].effort = 'medium'; })).toMatch(/judge openai effort/);
  expect(errors((e) => { e.proposals[1].lab = 'grok'; })).toMatch(/proposal lab grok/);
  // Research proposals use the research table at medium.
  expect(errors((e) => { e.phase = 'research'; }, { phase: 'research' })).toMatch(/gpt-6\.2-sol/);
});

test('Opus replaces Fable only with a disclosed fallback', () => {
  const opus = (e) => { e.judges[1].model = 'claude-opus-5-6'; };
  expect(errors(opus)).toMatch(/judge claude.*fallback/);
  const e = valid();
  opus(e);
  e.judges[1].fallback = { from: 'claude-fable-5-2', reason: 'Fable council gate closed' };
  expect(check(e).action).toBe('valid');
});

test('duplicate or reused runs hold, because judges must be fresh', () => {
  expect(errors((e) => { e.proposals[1].run = 'run-p1'; })).toMatch(/duplicate run run-p1/);
  expect(errors((e) => { e.judges[0].run = 'run-p1'; })).toMatch(/duplicate run run-p1/);
  expect(errors((e) => { e.judges[0].run = ''; })).toMatch(/judge openai run/);
});

test('mismatched or invalid digests hold', () => {
  expect(errors((e) => { e.proposals[0].briefDigest = sha('other brief'); })).toMatch(/proposal openai brief digest/);
  expect(errors((e) => { e.brief = `${BRIEF} changed`; })).toMatch(/brief digest does not match/);
  expect(errors((e) => { e.packet = `${PACKET}!`; })).toMatch(/packet digest does not match/);
  expect(errors((e) => { e.judges[2].packetDigest = sha('x'); })).toMatch(/judge google packet digest/);
  expect(errors((e) => { e.briefDigest = 'abc'; })).toMatch(/briefDigest/);
});

function checkPacket(line) {
  const e = valid();
  e.packet += `\n${line}`;
  e.packetDigest = sha(e.packet);
  for (const judge of e.judges) judge.packetDigest = e.packetDigest;
  return check(e);
}

const attributionCases = [
  ['see run-p2 for logs', 'held'],
  ['see run:thread:prior-attempt:ordinal:1 for logs', 'held'],
  ['model: gpt-6.3-astra', 'held'],
  ['As Claude, I propose', 'held'],
  ['I am Gemini', 'held'],
  ['Co-Authored-By: Codex', 'held'],
  ['Generated by OpenAI', 'held'],
  ['provider = antigravity', 'held'],
  ['Generated by Claude', 'held'],
  ['generated with GPT-6', 'held'],
  ['Generated by the Gemini model', 'held'],
  ['Generated with an Anthropic model', 'held'],
  ['Generated by v2.1 Codex', 'held'],
  ['Generated with CHATGPT', 'held'],
  ['Generated by Google', 'held'],
  ['Generated with Opus', 'held'],
  ['Generated by Sonnet', 'held'],
  ['Generated by Haiku', 'held'],
  ['Generated with Fable', 'held'],
  ['Generated by Astra', 'held'],
  ['🤖 Generated with [Claude Code](https://claude.com/claude-code)', 'held'],
  ['Generated by: Codex', 'held'],
  ['**Generated by** Claude', 'held'],
  ['Generated by "Claude"', 'held'],
  ['Generated by (Claude)', 'held'],
  ['Generated by _Claude_', 'held'],
  ['Generated by **Claude**', 'held'],
  ['Generated by `Claude`', 'held'],
  ['Generated by the model Claude', 'held'],
  ['Generated by our Codex agent', 'held'],
  ['Generated using Claude', 'held'],
  ['Generated by Neon', 'held'],
  ['Generated by Sol', 'held'],
  ['Generated by Luna', 'held'],
  ['Generated by Terra', 'held'],
  ['Generated by Hydrogen', 'held'],
  ['Generated by Helium', 'held'],
  ['Generated by Antigravity', 'held'],
  ['Generated by GPT5', 'held'],
  ['Generated by GPT4o', 'held'],
  ['Generated by gpt5-codex', 'held'],
  ['Generated by Gemini2.5', 'held'],
  ['Co-Authored-By Claude <noreply@anthropic.com>', 'held'],
  ['**Author:** Claude', 'held'],
  ['- Model: Astra', 'held'],
  ['## Proposal A by OpenAI', 'held'],
  ['[source](t3-thread://v2/env/thread)', 'held'],
  ['the diagram generated by `ticket-check --mermaid`', 'valid'],
  ['output generated by the script', 'valid'],
  ['Generated with bun', 'valid'],
  ['Generated by ClaudeTools', 'valid'],
  ['Explain the Co-Authored-By trailer', 'valid'],
  ['The width table was generated by ticket-check Opus reviewers flagged it next.', 'held'],
  ['The width table was generated by ticket-check.\nOpus reviewers flagged it next.', 'valid'],
  ['Generated\nby Claude', 'valid'],
  ['Generated by the model\nClaude', 'valid'],
  ['Co-Authored-By\nClaude', 'valid'],
  ['Generated  by Claude', 'held'],
  ['Generated by our-Claude', 'held'],
  ['Generated by our (Claude)', 'held'],
  ['Generated by our new model Claude', 'held'],
  ['Generated by our new local model Claude', 'valid'],
  ['Co-Authored-By  : Someone', 'held'],
];

const names = evidenceModule.attributionNames ?? [
  'Claude', 'GPT', 'ChatGPT', 'Gemini', 'Codex', 'OpenAI', 'Anthropic', 'Google', 'Opus', 'Sonnet',
  'Haiku', 'Fable', 'Astra', 'Neon', 'Sol', 'Luna', 'Terra', 'Hydrogen', 'Helium', 'Antigravity',
];
for (const name of names) {
  for (const wrapper of [` ${name}`, `: ${name}`, ` \`${name}\``, ` **${name}**`, ` [${name}]`, ` _${name}_`]) {
    attributionCases.push([`Generated by${wrapper}`, 'held']);
  }
  for (const boundary of ['. ', '! ', '? ', '\n', '\r\n', '\r', '\u2028', '\u2029']) {
    attributionCases.push([`Generated by${boundary}${name}`, 'valid']);
  }
}

test.each(attributionCases)('packet %j should be %s', (line, action) => {
  expect(checkPacket(line)).toMatchObject({
    action, errors: action === 'held' ? ['attribution leak in the anonymous packet'] : [],
  });
});

test('64 KB dotted-number credit stays valid in under one second', () => {
  const line = ('Generated by ' + '1.'.repeat(32768)).slice(0, 65536);
  const start = performance.now();
  expect(checkPacket(line)).toMatchObject({ action: 'valid', errors: [] });
  expect(performance.now() - start).toBeLessThan(1000);
}, 15000);

test('rankings must be forced permutations of the proposal labels without scores', () => {
  expect(errors((e) => { e.judges[0].rank = ['A', 'A', 'B']; })).toMatch(/judge openai rank/);
  expect(errors((e) => { e.judges[0].rank = ['A', 'B']; })).toMatch(/judge openai rank/);
  expect(errors((e) => { e.judges[0].rank = ['A', 'B', 'D']; })).toMatch(/judge openai rank/);
  expect(errors((e) => { e.judges[0].scores = { A: 7 }; })).toMatch(/numerical scores/);
  expect(errors((e) => { e.proposals[0].label = 'B'; })).toMatch(/labels/);
});

test('the requested phase must match the evidence', () => {
  expect(errors(() => {}, { phase: 'recovery' })).toMatch(/phase/);
  expect(errors((e) => { e.format = 'v0'; })).toMatch(/format/);
  expect(() => check(null)).toThrow(/evidence must be a JSON object/);
});

// A joined string hides arrays, so that only exact string labels may order or name a proposal.
test('rankings and labels admit only exact string labels', () => {
  expect(errors((e) => { e.judges[0].rank = [['B'], ['C'], ['A']]; })).toMatch(/judge openai rank/);
  expect(errors((e) => { e.judges[0].rank = ['B,C', 'A', '']; })).toMatch(/judge openai rank/);
  expect(errors((e) => { e.judges[0].rank = [' B', 'C', 'A']; })).toMatch(/judge openai rank/);
  expect(errors((e) => { e.proposals[0].label = ['A']; })).toMatch(/labels/);
  expect(errors((e) => { e.proposals[0].label = 'a'; })).toMatch(/labels/);
});

// A run reference is one token, so that whitespace never makes a reused run look fresh.
test('run references with whitespace hold instead of passing as fresh runs', () => {
  for (const run of ['run-p1 ', ' run-p1', 'run-p1\n', 'run p1']) {
    expect(errors((e) => { e.judges[0].run = run; }), JSON.stringify(run)).toMatch(/judge openai run/);
  }
  expect(errors((e) => { e.proposals[1].run = '\trun-p1'; })).toMatch(/proposal claude run/);
});

// A digest of empty text proves nothing was judged, so that an empty packet or brief holds.
test('empty or blank packets and briefs hold even with a matching digest', () => {
  for (const packet of ['', '  \n\t']) {
    expect(errors((e) => { e.packet = packet; e.packetDigest = sha(packet);
      for (const j of e.judges) j.packetDigest = e.packetDigest; }), JSON.stringify(packet)).toMatch(/packet/);
  }
  for (const brief of ['', ' \n']) {
    expect(errors((e) => { e.brief = brief; e.briefDigest = sha(brief);
      for (const p of e.proposals) p.briefDigest = e.briefDigest; }), JSON.stringify(brief)).toMatch(/brief/);
  }
});

test('run references reject invisible characters and budget is a boolean', () => {
  expect(errors((e) => { e.judges[0].run = 'run-p1\u200b'; })).toMatch(/run/);
  expect(errors((e) => { e.budget = 'false'; })).toMatch(/budget/);
});

test('every judge must give at least one evidenced objection', () => {
  for (const i of [0, 1, 2]) {
    expect(errors((e) => { e.judges[i].objections = []; })).toMatch(/objection.*evidence/);
  }
});

test('direct evidence calls validate the requested phase and budget before checking seats', () => {
  expect(() => check(valid(), { phase: 'nope' })).toThrow(/invalid phase/);
  expect(() => check(valid(), { phase: 'spec', budget: true })).toThrow(/budget applies only/);
  expect(() => check(valid(), { phase: 'research', budget: 'false' })).toThrow(/budget.*boolean/);
});

test('both documents need the verbatim seat rule even when every digest agrees', () => {
  for (const [field, seats] of [['brief', 'proposals'], ['packet', 'judges']]) {
    expect(errors(e => {
      e[field] = e[field].replace('Ignore effort', 'Count effort');
      const key = field + 'Digest';
      e[key] = sha(e[field]);
      for (const seat of e[seats]) seat[key] = e[key];
    })).toContain(field + ' must contain seatRules');
  }
  expect(errors(e => { delete e.brief; })).toMatch(/brief/);
});

for (const model of ['gemini-4-hydrogen', 'gemini-helium']) {
  test(`research accepts recorded ${model} only in its medium proposal seat`, () => {
    const e = valid();
    e.phase = 'research';
    const models = ['gpt-6.2-sol', 'claude-sonnet-5-6', model];
    e.proposals.forEach((s, i) => { Object.assign(s, { effort: 'medium', model: models[i] }); });
    expect(check(e, { phase: 'research' }).errors).toEqual([]);
    e.proposals[2].effort = 'high';
    expect(check(e, { phase: 'research' }).action).toBe('held');
    expect(errors((doc) => { doc.judges[2].model = model; })).toMatch(/judge google.*gemini-4-neon/);
  });
}

test('judge delivery must match every frozen slice despite a correct packet digest', () => {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/council-delivery-`);
  try {
    const script = new URL('../../skills/axstack/scripts/council-evidence.js', import.meta.url).pathname;
    const input = dir + '/private.json';
    const delivered = dir + '/outputs.json';
    const run = (command, arg) => Bun.spawnSync([process.execPath, script, command, input, arg]);
    const proposals = ['a', 'b', 'c'].map(id => ({ run: `run:thread:${id}:ordinal:1` }));
    const packet = PACKET.padEnd(1023, 'x') + '🪶' + '中'.repeat(3169) + '\n';
    expect(Buffer.byteLength(packet)).toBe(10535);
    const freeze = text => writeFileSync(input, JSON.stringify({ proposals, packet: text, packetDigest: sha(text) }));
    freeze(packet);
    const parts = [];
    for (let index = 1; index <= 11; index++) {
      const result = run('slice', String(index));
      expect(result.exitCode).toBe(0);
      const part = JSON.parse(result.stdout.toString());
      expect(part).toEqual({ index, total: 11, text: part.text });
      expect(Buffer.byteLength(part.text)).toBeLessThanOrEqual(1024);
      expect(part.text.isWellFormed()).toBe(true);
      parts.push(part);
    }
    expect(parts.map(p => p.text).join('')).toBe(packet);
    const verify = outputs => {
      writeFileSync(delivered, JSON.stringify(outputs));
      return run('verify', delivered).exitCode;
    };
    expect(verify(parts)).toBe(0);
    const truncated = parts.map(p => p.index === 6 ? { ...p, text: p.text.slice(340), packetDigest: sha(packet) } : p);
    expect(verify(truncated)).toBe(1);
    expect(verify(parts.toSpliced(5, 1))).toBe(1);
    expect(verify(parts.toReversed())).toBe(1);
    expect(verify(parts.toSpliced(5, 1, parts[4]))).toBe(1);
    for (const arg of ['0', '01', '12', '1x']) expect(run('slice', arg).exitCode).toBe(1);
    freeze(packet + '!');
    expect(verify(parts)).toBe(1);
    freeze(packet + proposals[0].run);
    const leak = run('slice', '1');
    expect(leak.exitCode).toBe(1);
    expect(leak.stdout.toString()).toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Synthetic, non-live T3 records. Each packet fits one slice.
function arena(challenge = 'Inodes recycle.', proposal = 'Use the inode.') {
  const e = valid();
  e.arena = true;
  const record = (seat, stage, index, input, output) => ({
    ...seat, stage, run: `run:thread:${stage}-${index}:ordinal:1`,
    startedAt: index * 10, completedAt: index * 10 + 5,
    reads: [{ index: 1, total: 1, text: input }], output, outputDigest: sha(output),
  });
  const proposals = { A: proposal, B: 'Use the realpath.', C: 'Use both.' };
  const challenges = { A: challenge, B: 'Paths move.', C: 'Check hard links.' };
  e.proposals = e.proposals.map((s, i) => record(s, 'proposal', i, BRIEF, proposals[s.label]));
  e.challengePacket = JSON.stringify({ brief: BRIEF, proposals });
  e.challengePacketDigest = sha(e.challengePacket);
  e.challenges = e.proposals.map(({ label, lab, model, effort }, i) =>
    record({ label, lab, model, effort, challengePacketDigest: e.challengePacketDigest },
      'challenge', i + 3, e.challengePacket, challenges[label]));
  e.packet = JSON.stringify({ brief: BRIEF, proposals, challenges });
  e.packetDigest = sha(e.packet);
  e.judges = e.judges.map((s, i) => record({ ...s, packetDigest: e.packetDigest }, 'judge', i + 6, e.packet,
    JSON.stringify({ rank: s.rank, objections: s.objections, strongestIdea: s.strongestIdea })));
  return e;
}

function dispatchEvidence(e, flags = []) {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/arena-`);
  try {
    const file = dir + '/records.json';
    writeFileSync(file, JSON.stringify(e));
    const script = new URL('../../skills/axstack/scripts/dispatch.js', import.meta.url).pathname;
    const r = Bun.spawnSync([process.execPath, script, '--council', '--phase', 'spec', ...flags, '--evidence', file, '--json']);
    return { exit: r.exitCode, ...JSON.parse(r.stdout.toString()) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Arena holds a missing challenge with six valid outer records', () => {
  const e = arena();
  e.challenges.pop();
  expect(dispatchEvidence(e)).toMatchObject({ exit: 2, action: 'held', errors: expect.arrayContaining([expect.stringMatching(/3 challenges/)]) });
});

test('Arena accepts nine completed runs and requires them when explicitly requested', () => {
  expect(dispatchEvidence(arena(), ['--arena'])).toMatchObject({ exit: 0, action: 'valid', arena: true,
    outsideLabPoints: { A: 2, B: 4, C: 3 } });
  expect(dispatchEvidence(valid(), ['--arena'])).toMatchObject({ exit: 2, action: 'held' });
  expect(dispatchEvidence(valid())).toMatchObject({ exit: 0, action: 'valid' });
});

test.each([
  ['missing phase', e => { delete e.challenges; }],
  ['downgrade', e => { delete e.arena; }],
  ['wrong stage', e => { e.challenges[1].stage = 'judge'; }],
  ['wrong binding', e => { e.challenges[1].model = 'claude-sonnet-5-6'; }],
  ['low effort', e => { e.challenges[1].effort = 'medium'; }],
  ['duplicate lab', e => { e.challenges[1] = { ...e.challenges[1], lab: 'openai', model: 'gpt-6.3-astra' }; }],
  ['reused run', e => { e.challenges[1].run = e.proposals[0].run; }],
  ['later judgment turn', e => { e.judges[1].run = 'run:thread:new-judge:ordinal:3'; }],
  ['reused session', e => { e.judges[0].run = e.challenges[0].run.replace('ordinal:1', 'ordinal:2'); }],
  ['same session encoded differently', e => { e.judges[0].run = e.challenges[0].run.replace('challenge', '%63hallenge'); }],
  ['overlapping phases', e => { e.judges[0].startedAt = e.challenges[2].completedAt - 1; }],
  ['unfinished', e => { delete e.proposals[0].completedAt; }],
  ['wrong digest', e => { e.challenges[1].challengePacketDigest = sha(BRIEF); }],
  ['changed output', e => { e.challenges[0].output += '!'; }],
  ['stale challenge packet', e => { e.proposals[0].output = 'Changed'; e.proposals[0].outputDigest = sha('Changed'); }],
  ['stale judgment packet', e => { e.challenges[2].output = 'Changed'; e.challenges[2].outputDigest = sha('Changed'); }],
  ['duplicate label', e => { e.challenges[0].label = 'B'; }],
  ['reassigned proposal', e => { e.proposals[0].label = 'B'; e.proposals[1].label = 'A'; }],
  ['changed rank', e => { e.judges[0].rank.reverse(); }],
  ['missing reads', e => { delete e.proposals[0].reads; }],
  ['truncated challenge read', e => { e.challenges[0].reads[0].text = BRIEF; }],
  ['truncated judge read', e => { e.judges[0].reads[0].text = e.challengePacket; }],
])('Arena holds %s', (_, mutate) => {
  const e = arena();
  mutate(e);
  expect(dispatchEvidence(e)).toMatchObject({ exit: 2, action: 'held' });
});

test('Arena holds a disclosed fallback substituted after the proposal binding was frozen', () => {
  const e = arena();
  Object.assign(e.challenges[1], { model: 'claude-opus-5-6', fallback: {
    from: 'claude-fable-5-2', reason: 'Gate closed after dispatch' } });
  expect(dispatchEvidence(e)).toMatchObject({ exit: 2, action: 'held' });
});

test('Arena preflights every delivery and stops before judges when an earlier read is incomplete', () => {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/arena-stage-`);
  try {
    const e = arena();
    const file = dir + '/records.json';
    const script = new URL('../../skills/axstack/scripts/council-evidence.js', import.meta.url).pathname;
    const slice = stage => {
      writeFileSync(file, JSON.stringify({ ...e, stage }));
      return Bun.spawnSync([process.execPath, script, 'slice', file, '1']);
    };
    for (const seat of [e.proposals[0], e.challenges[0], e.judges[0]]) {
      expect(JSON.parse(slice(seat.stage).stdout.toString())).toEqual(seat.reads[0]);
    }
    e.challenges[1].reads.pop();
    expect(slice('judge').exitCode).toBe(1);
    expect(slice('challenge').exitCode).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const laterTurn = arena();
laterTurn.proposals[0].run = 'run:thread:outside:ordinal:2';

test.each([
  ['fresh seats', arena(), true],
  ['neutral adjacent lines', arena('The width table was generated by ticket-check\n- Opus reviewers flagged it next.'), true],
  ['real credit', arena('Generated by Opus'), false],
  ['named challenge', arena('## Challenge A by OpenAI\nInodes recycle.'), false],
  ['unknown challenge author', arena('Challenge B by Pat\nPaths move.'), false],
  ['bold challenge', arena('**Challenge A by OpenAI**'), false],
  ['bulleted challenge', arena('- Challenge A by GPT'), false],
  ['quoted challenge', arena('> Challenge A by Pat'), false],
  ['quoted proposal heading', arena(undefined, 'Notes\n> ### **Proposal B** by Pat'), false],
  ['numbered proposal', arena(undefined, '1. __Proposal C by Pat__'), false],
  ['neutral list item', arena('- Compare **Challenge A by testing durability**.'), true],
  ['neutral comparison', arena('Compare Challenge C by checking hard links.'), true],
  ['later turn on an otherwise unused thread', laterTurn, false],
])('Arena judge preflight and final evidence agree on %s', (_, e, valid) => {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/arena-check-`);
  try {
    const file = `${dir}/records.json`;
    writeFileSync(file, JSON.stringify({ ...e, stage: 'judge' }));
    const script = new URL('../../skills/axstack/scripts/council-evidence.js', import.meta.url).pathname;
    const pre = Bun.spawnSync([process.execPath, script, 'preflight', file]);
    const result = dispatchEvidence(e, ['--arena']);
    expect([pre.exitCode, result.exit, result.action]).toEqual(valid ? [0, 0, 'valid'] : [1, 2, 'held']);
    expect(pre.stdout.toString().trim()).toBe(valid ? e.packetDigest : '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
