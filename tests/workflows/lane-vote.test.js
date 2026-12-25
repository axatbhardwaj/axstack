import { expect, test } from 'bun:test';
import { countVotes } from '../../skills/axstack/scripts/lane-vote.js';
import { canonicalDigest } from '../../skills/axstack/scripts/lib/canonical-digest.js';
import { laneVote } from './lane-vote-fixture.js';

test('canonical JSON preserves arrays, text and nested keys including __proto__', () => {
  const raw = '{"A":[{"__proto__":true,"a":"é "},2],"z":3}';
  const expected = new Bun.CryptoHasher('sha256').update(raw).digest('hex');
  const data = JSON.parse('{"z":3,"A":[{"a":"é ","__proto__":true},2]}');
  expect(canonicalDigest(data)).toBe(expected);
  data.A.reverse();
  expect(canonicalDigest(data)).not.toBe(expected);
  data.A.reverse()[0].a = 'é';
  expect(canonicalDigest(data)).not.toBe(expected);
});

test.each([
  [['fast', 'fast', 'fast'], 'fast'],
  [['fast', 'fast', 'normal'], 'normal'],
  [['normal', 'normal', 'normal'], 'normal'],
  [['fast', 'fast', 'sensitive'], 'sensitive'],
  // A missing model keeps a change out of fast and never hides a sensitive vote.
  [['fast', 'fast'], 'normal'],
  [['fast', 'sensitive'], 'sensitive'],
  [['fast'], 'normal'],
])('votes %j give the lane %s', (lanes, lane) => {
  expect(countVotes(laneVote(...lanes))).toEqual({ verdict: 'proceed', lane });
});

test('work that most voters call unneeded is dropped', () => {
  const answers = (...needed) => {
    const record = laneVote(...needed.map(() => 'normal'));
    for (const [i, vote] of record.votes.entries()) vote.needed = needed[i];
    return countVotes(record).verdict;
  };
  expect(answers(true, true, false)).toBe('proceed');
  expect(answers(true, false, false)).toBe('drop');
  expect(answers(true, false)).toBe('drop');
  const tie = laneVote('normal', 'normal');
  tie.votes[0].needed = false;
  expect(countVotes(tie).reason).toBe('drop, because no majority sees a need');
});

test.each([
  ['no record', () => undefined],
  ['no summary', record => ({ ...record, summary: ' ' })],
  ['no votes', record => ({ ...record, votes: [] })],
  ['an unknown model', record => { record.votes[0].model = 'claude-opus-5-6'; }],
  ['one model twice', record => { record.votes[0] = { ...record.votes[1], run: 'other' }; }],
  ['one run twice', record => { record.votes[0].run = record.votes[1].run; }],
  ['a missing run', record => { delete record.votes[0].run; }],
  ['an unclear need', record => { record.votes[0].needed = 'yes'; }],
  ['an unknown lane', record => { record.votes[0].lane = 'safe'; }],
  ['an empty vote', record => { record.votes[0] = null; }],
])('%s holds despite two valid votes', (_, change) => {
  const record = laneVote();
  const changed = change(record);
  expect(countVotes(_ === 'no record' ? undefined : changed ?? record).verdict).toBe('hold');
});
