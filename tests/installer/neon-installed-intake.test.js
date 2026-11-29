// Cross-package acceptance (#772 x #773): the mixed intake driver choice through the installed
// preset and installed helpers, exactly as a driver runs them. Fixture facts only; no live quota.
import { expect, test } from 'bun:test';
import { catalog, facts, NOW, observation, OTHER_ACCOUNT } from '../workflows/driver-select-fixture.js';
import { CURRENT, host } from './release-pair.js';

const NEON = (effort) => ({ instanceId: 'antigravity', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: effort }] });
const OPUS = { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] };

function installed(preset = 'mixed') {
  const h = host();
  h.install(CURRENT, preset);
  const caps = h.save('catalog.json', catalog());
  let n = 0;
  const start = (input, tamper = (d) => d) => {
    const factsPath = h.save(`facts-${++n}.json`, input);
    const select = h.helper('driver-select.js', ['--facts', factsPath, '--capabilities', caps, '--now', String(NOW)]);
    const decision = select.out ? JSON.parse(select.out) : null;
    const plan = h.helper('dispatch-plan.js', ['--role', 'axstack-owner', '--roles', h.rolesPath, '--capabilities', caps,
      '--kind', 'launch', '--driver-facts', factsPath, '--decision', h.save(`decision-${n}.json`, tamper(decision)),
      '--now', String(NOW)]);
    return { decision, status: plan.status, out: plan.out, payload: plan.status === 0 ? JSON.parse(plan.out) : null };
  };
  return { h, start };
}

test.each([
  ['68/55 binds Neon Medium', facts(), NEON('medium')],
  ['68/49 binds Opus High', facts(observation({ fiveHour: 0.68, weekly: 0.49 })), OPUS],
  ['held activation binds Opus High', facts({ configText: JSON.stringify({ schemaVersion: 1 }) }), OPUS],
  ['an unmatched serving account binds Opus High', (() => {
    const f = facts(); f.identity.dispatch.accountRef = OTHER_ACCOUNT; return f;
  })(), OPUS],
  ['explicit Neon High below reserve binds Neon High',
    facts({ ...observation({ fiveHour: 0.1, weekly: 0.1 }), explicit: { model: 'neon', effort: 'high' } }), NEON('high')],
])('installed mixed intake: %s', (_, input, selection) => {
  // Overridden config bytes need their own digest.
  if (input.configText) input.configDigest = new Bun.CryptoHasher('sha256').update(input.configText).digest('hex');
  const r = installed().start(input);
  expect(r.status, r.out).toBe(0);
  expect(r.payload.modelSelection).toEqual(selection);
  expect(r.payload.runtimeMode).toBe('full-access');
});

test('a tampered decision or a manual entry produces zero launch payloads', () => {
  const { start } = installed();
  const tampered = start(facts(), (d) => ({ ...d, binding: { ...d.binding, model: 'gemini-pro-orchestrator-neon' } }));
  expect(tampered.status).toBe(2);
  expect(tampered.out).toBe('');
  const manual = start(facts({ entry: 'manual', manual: { current: { providerInstanceId: 'claudeAgent',
    model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' } } }));
  expect(manual.status).toBe(2);
  expect(manual.out).toBe('');
});

test.each(['claude-only', 'codex-only'])('installed %s keeps its owner role and never binds a mixed driver', (preset) => {
  const r = installed(preset).start(facts({ preset }));
  expect(r.decision).toMatchObject({ disposition: 'legacy', binding: null });
  expect(r.status).toBe(2);
  expect(r.out).toBe('');
});
