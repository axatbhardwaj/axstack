// Cross-package upgrade and rollback acceptance for #770 (r4 §3 retirement, §4.3 rollback).
// Every step uses the ordinary installed CLI and installed helpers of each release.
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { intakeFixture, NOW } from '../workflows/fleet-route-intake-fixture.js';
import { CURRENT, PRIOR, capabilities, host, priorAvailable, priorRelease } from './release-pair.js';

const RETIRED = ['axstack-arena-candidate-grok', 'axstack-research-x'];
// Expected installed dispatch targets; the snapshot field shape stays the binding package's choice.
const neon = (effort) => ({ providerInstanceId: 'antigravity', model: 'gemini-4-neon',
  options: [{ id: 'thought_level', value: effort }] });
const OPUS_HIGH = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] };
const NEW_SEATS = {
  'axstack-arena-candidate-opus': OPUS_HIGH,
  'axstack-planner-opus': OPUS_HIGH,
  'axstack-arena-candidate-neon': neon('high'),
  'axstack-research-code-neon': neon('medium'),
  'axstack-research-web-neon': neon('medium'),
  'axstack-explore-codebase-neon': neon('medium'),
  'axstack-research-code-neon-high': neon('high'),
  'axstack-research-web-neon-high': neon('high'),
  'axstack-explore-codebase-neon-high': neon('high'),
};
const prior = priorAvailable();
const missing = `prior release ${PRIOR.version} (${PRIOR.commit}) is absent from Git history`;
// A shallow checkout reports a skip. Only the ci.yml test step sets AXSTACK_REQUIRE_PRIOR_RELEASE,
// so PR CI fails loudly without history while the shallow tag-publish checkout still skips.
const gated = test.skipIf(!prior);
// Each case runs several real installs (prior and current releases); CI runners need more than 5s.
const MULTI_INSTALL_TIMEOUT_MS = 60_000;
if (!prior && Bun.env.AXSTACK_REQUIRE_PRIOR_RELEASE === '1') {
  test('CI checkout includes the prior release for upgrade and rollback acceptance', () => {
    throw new Error(`${missing}; set fetch-depth: 0 on actions/checkout`);
  });
} else if (!prior) console.warn(`neon-upgrade-rollback: skipped; ${missing}`);

const ids = (text) => JSON.parse(text).roles.map((role) => role.id);
const snapshotOf = (h, name, text) => h.save(`${name}.json`, text);

function plan(h, rolesPath, caps, id, kind = 'task') {
  return h.helper('dispatch-plan.js', ['--role', id, '--roles', rolesPath, '--capabilities', caps, '--kind', kind]);
}

let intakes = 0;
function intake(h, change = () => {}) {
  const f = intakeFixture();
  change(f);
  const name = `facts-${++intakes}`;
  mkdirSync(join(h.root, name));
  const facts = join(h.root, name);
  h.save(`${name}/input.json`, f.bind());
  const r = h.helper('fleet-route.js', ['plan', '--facts', facts, '--config', h.save('fleet-config.json', f.config),
    '--config-digest', f.input.configDigest, '--now', String(NOW), '--json']);
  return { status: r.status, err: r.err, report: r.out ? JSON.parse(r.out) : null };
}

gated('upgrading a prior mixed install gives new runs exact Neon and Opus seats and leaves the original run pinned', () => {
  const h = host();
  const caps = h.save('capabilities.json', capabilities());
  h.install(priorRelease(), 'mixed');
  const original = h.roles();
  const originalRun = snapshotOf(h, 'original-run-roles', original);
  expect(ids(original)).toEqual(expect.arrayContaining(RETIRED));

  expect(h.install(CURRENT, 'mixed').out).toMatch(/preset mixed: ready/i);
  const upgraded = h.roles();
  for (const id of RETIRED) {
    expect(ids(upgraded)).not.toContain(id);
    const fresh = plan(h, h.rolesPath, caps, id);
    expect(fresh.status, id).toBe(2);
    expect(fresh.out, id).toBe('');
  }
  for (const [id, target] of Object.entries(NEW_SEATS)) {
    const seat = plan(h, h.rolesPath, caps, id);
    expect(seat.status, `${id}: ${seat.err}`).toBe(0);
    expect(JSON.parse(seat.out), id).toEqual({ inputs: expect.any(Object), target, runtimeMode: 'full-access' });
  }
  const author = plan(h, h.rolesPath, caps, 'axstack-author');
  expect(author.status, author.err).toBe(0);
  expect(JSON.parse(author.out)).toMatchObject({ isolation: 'worktree', target: OPUS_HIGH });

  // The installer never touches a run's pinned snapshot, and the original run is never rerouted.
  expect(readFileSync(originalRun, 'utf8')).toBe(original);
  expect(intake(h, (f) => { f.input.intake.routed = true; }).report)
    .toMatchObject({ disposition: 'stay', reason: 'already-routed' });
}, MULTI_INSTALL_TIMEOUT_MS);

for (const preset of ['mixed', 'claude-only', 'codex-only']) {
  gated(`upgrading a prior ${preset} install leaves no Grok seat or readiness dependency for new runs`, () => {
    const h = host();
    const caps = h.save('capabilities.json', capabilities());
    h.install(priorRelease(), preset);
    expect(ids(h.roles())).toEqual(expect.arrayContaining(RETIRED));
    const upgrade = h.install(CURRENT, preset);
    expect(upgrade.out).toMatch(new RegExp(`preset ${preset}: ready`, 'i'));
    // The upgrade reports the retirement once; no other line (readiness included) names Grok.
    const lines = upgrade.out.split('\n');
    const removed = lines.find((line) => line.startsWith('removed role IDs: '));
    expect(removed?.slice('removed role IDs: '.length).split(', ').sort()).toEqual([...RETIRED].sort());
    expect(lines.filter((line) => /grok/i.test(line) && !line.startsWith('removed role IDs:'))).toEqual([]);
    const { roles } = JSON.parse(h.roles());
    expect(roles.filter((r) => RETIRED.includes(r.id) || r.provider === 'grok')).toEqual([]);
    for (const id of RETIRED) expect(plan(h, h.rolesPath, caps, id).status, id).toBe(2);
    if (preset !== 'mixed') expect(roles.filter((r) => r.provider === 'antigravity')).toEqual([]);
  }, MULTI_INSTALL_TIMEOUT_MS);
}

gated('rolling back restores the prior mixed preset and intake for new runs while in-flight pins never repin', () => {
  const h = host();
  const caps = h.save('capabilities.json', capabilities());
  const release = priorRelease();
  const observe = () => ({
    roles: h.roles(),
    owner: plan(h, h.rolesPath, caps, 'axstack-owner', 'launch'),
    author: plan(h, h.rolesPath, caps, 'axstack-author'),
    intake: intake(h),
  });
  h.install(release, 'mixed');
  const before = observe();
  expect(before.intake.report).toMatchObject({ disposition: 'launch' });

  h.install(CURRENT, 'mixed');
  const inFlight = h.roles();
  const inFlightRun = snapshotOf(h, 'in-flight-run-roles', inFlight);
  expect(ids(inFlight)).toContain('axstack-arena-candidate-neon');

  expect(h.install(release, 'mixed').out).toMatch(/preset mixed: ready/i);
  // New runs see exactly the prior preset, bindings and intake decision.
  expect(observe()).toEqual(before);
  for (const id of Object.keys(NEW_SEATS)) expect(plan(h, h.rolesPath, caps, id).status, id).toBe(2);

  // The in-flight run keeps its snapshot: its Opus author pin still binds exactly.
  expect(readFileSync(inFlightRun, 'utf8')).toBe(inFlight);
  const author = plan(h, inFlightRun, caps, 'axstack-author');
  expect(author.status, author.err).toBe(0);
  expect(JSON.parse(author.out)).toMatchObject({ target: OPUS_HIGH });
  // A prior helper cannot serve its Neon pin: it holds and never substitutes another model.
  const pinned = plan(h, inFlightRun, caps, 'axstack-arena-candidate-neon');
  expect(pinned.status).toBe(2);
  expect(pinned.out).toBe('');
}, MULTI_INSTALL_TIMEOUT_MS);

// Review F5: a held candidate-era run recovers only on its same pin after the serving release returns.
gated('a pending Neon run held across rollback resumes on its same pin after reinstalling, keeping receipts', () => {
  const h = host();
  const caps = h.save('capabilities.json', capabilities());
  h.install(priorRelease(), 'mixed');
  h.install(CURRENT, 'mixed');
  const pinned = h.roles();
  const run = snapshotOf(h, 'held-run-roles', pinned);
  const receipt = h.save('held-run-receipt.json', { clientRequestId: 'run:neon:a1', status: 'completed', model: 'gemini-4-neon' });
  const receiptBytes = readFileSync(receipt, 'utf8');

  h.install(priorRelease(), 'mixed');
  const held = plan(h, run, caps, 'axstack-arena-candidate-neon');
  expect(held.status).toBe(2);
  expect(held.out).toBe('');

  h.install(CURRENT, 'mixed');
  const resumed = plan(h, run, caps, 'axstack-arena-candidate-neon');
  expect(resumed.status, resumed.err).toBe(0);
  expect(JSON.parse(resumed.out).target).toEqual(NEW_SEATS['axstack-arena-candidate-neon']);
  expect(readFileSync(run, 'utf8')).toBe(pinned);
  expect(readFileSync(receipt, 'utf8')).toBe(receiptBytes);
  expect(h.roles()).toBe(pinned);
}, MULTI_INSTALL_TIMEOUT_MS);
