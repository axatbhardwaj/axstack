import { expect, test } from 'bun:test';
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
  const opus = (e) => { e.judges[1].model = 'claude-opus-5-5'; };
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

test('attribution leaks in the anonymous packet hold', () => {
  for (const leak of ['see run-p2 for logs', 'model: gpt-6.3-astra', 'As Claude, I propose', 'I am Gemini',
    'Co-Authored-By: Codex', 'Generated by OpenAI', 'provider = antigravity',
    'Generated by Claude', 'generated with GPT-6', 'Generated by the Gemini model',
    'Generated with an Anthropic model', 'Generated by v2.1 Codex', 'Generated with CHATGPT',
    'Generated by Google', 'Generated with Opus', 'Generated by Sonnet', 'Generated by Haiku',
    'Generated with Fable', 'Generated by Astra']) {
    expect(errors((e) => { e.packet = `${PACKET}\n${leak}`; e.packetDigest = sha(e.packet);
      for (const j of e.judges) j.packetDigest = e.packetDigest; }), leak).toMatch(/attribution/);
  }
});

test.each([
  '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
  'Generated by: Codex', '**Generated by** Claude', 'Generated by "Claude"', 'Generated by (Claude)',
  'Generated by _Claude_', 'Generated by **Claude**', 'Generated by `Claude`',
  'Generated by the model Claude', 'Generated by our Codex agent', 'Generated using Claude',
  'Generated by Neon', 'Generated by Sol', 'Generated by Luna', 'Generated by Terra',
  'Generated by Hydrogen', 'Generated by Antigravity',
  'Generated by GPT5', 'Generated by GPT4o', 'Generated by gpt5-codex', 'Generated by Gemini2.5',
  'Co-Authored-By Claude <noreply@anthropic.com>',
])('attribution holds: %s', (line) => {
  expect(errors((e) => {
    e.packet += `\n${line}`;
    e.packetDigest = sha(e.packet);
    for (const judge of e.judges) judge.packetDigest = e.packetDigest;
  })).toBe('attribution leak in the anonymous packet');
});

test.each([
  'the diagram generated by `ticket-check --mermaid`',
  'output generated by the script',
  'Generated with bun',
  'Generated by ClaudeTools',
  'Explain the Co-Authored-By trailer',
])('anonymous prose passes: %s', (line) => {
  const e = valid();
  e.packet += `\n${line}`;
  e.packetDigest = sha(e.packet);
  for (const judge of e.judges) judge.packetDigest = e.packetDigest;
  expect(check(e)).toMatchObject({ action: 'valid', errors: [] });
});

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

test('common Markdown attribution and T3 thread links hold even with matching digests', () => {
  for (const leak of ['**Author:** Claude', '- Model: Astra', '## Proposal A by OpenAI', '[source](t3-thread://v2/env/thread)']) {
    expect(errors((e) => {
      e.packet += `\n${leak}`;
      e.packetDigest = sha(e.packet);
      for (const j of e.judges) j.packetDigest = e.packetDigest;
    }), leak).toMatch(/attribution/);
  }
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
