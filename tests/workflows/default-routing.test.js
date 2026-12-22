import { expect, test } from 'bun:test';
import { pacePools } from '../../skills/axstack/scripts/quota-pace.js';
import { decideDefault } from '../../skills/axstack/scripts/quota.js';
import { normalizeAntigravity } from '../../skills/axstack/scripts/quota-sources.js';
import { account, agy, catalogs, liveIo, NOW, settings, weekly } from './quota-fixtures.js';

const neon = { instanceId: 'antigravity', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] };
const astra = { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] };
const pools = (accounts, neonRemaining = null) => pacePools([...accounts,
  ...(neonRemaining === null ? [] : [normalizeAntigravity(agy({ neonWeekly: neonRemaining }), NOW)])], { now: NOW });

test('live io with only Antigravity 3p buckets: an unknown Neon incumbent yields to Astra 32 points ahead', () => {
  const s = settings();
  const before = JSON.stringify(s);
  const r = decideDefault(s, pools(liveIo()), catalogs());
  expect(r).toMatchObject({ action: 'update', lab: 'openai', selection: astra, projectOverrides: ['project'] });
  expect(JSON.stringify(s)).toBe(before);
});

test('an unknown Neon incumbent stays while Astra leads by under 10 points', () => {
  const codex = [account('x1', 'codex', [weekly(41)]), account('x2', 'codex', [weekly(41)])];
  expect(decideDefault(settings(), pools(codex), catalogs())).toMatchObject({ action: 'unchanged', selection: neon });
  const ahead = [account('x1', 'codex', [weekly(40)])];
  expect(decideDefault(settings(), pools(ahead), catalogs())).toMatchObject({ action: 'update', selection: astra });
});

test('Neon on pace keeps the default; Neon 10+ points behind Astra moves it to Astra high', () => {
  expect(decideDefault(settings(), pools(liveIo(), 0.8), catalogs()).action).toBe('unchanged');
  const r = decideDefault(settings(), pools(liveIo(), 0.4), catalogs());
  expect(r).toMatchObject({ action: 'update', lab: 'openai', selection: astra });
});

test('a configured Opus medium or legacy Sol xhigh default moves to the paced owner target when Astra leads', () => {
  for (const selection of [
    { instanceId: 'claudeAgent', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'medium' }] },
    { instanceId: 'codex', model: 'gpt-6.2-sol', options: [{ id: 'reasoningEffort', value: 'xhigh' }] },
  ]) {
    const s = { ...settings(), defaultModelSelection: selection };
    expect(decideDefault(s, pools(liveIo()), catalogs()).selection).toEqual(astra);
  }
});

test('every pool unknown holds and keeps the saved default', () => {
  const r = decideDefault(settings(), pools([]), catalogs());
  expect(r).toMatchObject({ action: 'held', selection: neon, reason: expect.stringMatching(/all pools unknown/) });
});

test('Google and OpenAI both blocked leave Opus medium eligible', () => {
  const spent = [account('x1', 'codex', [weekly(100)]), account('g', 'antigravity', [weekly(99.5)])];
  const r = decideDefault(settings(), pools([...liveIo().slice(0, 2), ...spent]), catalogs());
  expect(r.selection).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'medium' }] });
});

test('missing catalog models are named; Opus serves alone and a full gap holds instead of guessing', () => {
  const opus = decideDefault(settings(), pools(liveIo(), 0.8), catalogs(['gemini-4-neon', 'gpt-6.3-astra']));
  expect(opus).toMatchObject({ action: 'update', lab: 'claude', selection: { model: 'claude-opus-5-6' } });
  expect(opus.excluded.map((e) => e.model)).toEqual(['gemini-4-neon', 'gpt-6.3-astra']);
  const r = decideDefault(settings(), pools(liveIo(), 0.8), catalogs(['gemini-4-neon', 'gpt-6.3-astra', 'claude-opus-5-6']));
  expect(r.action).toBe('held');
  expect(r.excluded.map((e) => e.model)).toEqual(['gemini-4-neon', 'gpt-6.3-astra', 'claude-opus-5-6']);
  const none = decideDefault(settings(), pools(liveIo(), 0.8), []);
  expect(none.action).toBe('held');
});
